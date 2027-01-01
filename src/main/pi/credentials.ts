// Profile credentials live in agent/credentials/auth.json with agent/auth.json as a relative
// symlink. Only the trusted model helper mounts the writable credentials
// directory for inference. Its token refresh lock is shared with the host.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { readJsonRaw, writeText } from "../core/json-store";
import { assertContainedDir, readTextNoFollow } from "../core/safe-fs";
import { syncHostCompaction } from "./agent-settings";

export const CREDENTIALS_DIR = "credentials";

export function credentialsFile(profileDir: string): string {
  return join(profileDir, "agent", CREDENTIALS_DIR, "auth.json");
}

/** Migrate/create the credentials layout (idempotent). */
export function ensureCredentials(profileDir: string): void {
  const agent = join(profileDir, "agent");
  const dir = join(agent, CREDENTIALS_DIR);
  // Check before writing anything: an imported profile may contain symlinks.
  mkdirSync(profileDir, { recursive: true });
  if (existsSync(agent)) assertContainedDir(agent, profileDir);
  else mkdirSync(agent);
  if (existsSync(dir)) assertContainedDir(dir, profileDir);
  const real = join(dir, "auth.json");
  const link = join(agent, "auth.json");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let linkStat;
  try {
    linkStat = lstatSync(link);
  } catch {
    linkStat = null;
  }
  if (linkStat?.isFile()) {
    if (!existsSync(real)) renameSync(link, real);
    else unlinkSync(link);
  } else if (linkStat?.isSymbolicLink()) {
    // keep (assumed to be ours)
  } else if (linkStat) {
    return; // something unexpected (a directory?) — leave it alone
  }
  if (!existsSync(real)) writeInPlace(real, "{}\n");
  if (!linkStat || linkStat.isFile()) {
    try {
      symlinkSync(`${CREDENTIALS_DIR}/auth.json`, link);
    } catch {
      /* exists */
    }
  }
}

export function readCredentials(profileDir: string): Record<string, unknown> {
  return readAuthFile(credentialsFile(profileDir));
}

function readAuthFile(file: string): Record<string, unknown> {
  const text = readTextNoFollow(file, 4 * 1024 * 1024);
  try {
    const v = text ? (JSON.parse(text) as unknown) : {};
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Write without replacing the inode (running containers bind the same file). Non-blocking and
 * verified to be a regular file: the credentials folder is writable from inside sessions.
 */
export function writeInPlace(file: string, text: string): void {
  const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Credentials file is not a regular file");
    ftruncateSync(fd, 0);
    writeSync(fd, text, 0, "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Run `fn` holding pi's credentials lock: proper-lockfile's `<file>.lock` directory next to the
 * real file. Asynchronous (never blocks Electron's main thread), bounded, and only steals a lock
 * that is older than pi's own stale window (30 s for its async lock).
 */
export function withCredentialsLock<T>(profileDir: string, fn: () => T | Promise<T>): Promise<T> {
  return withPiFileLock(credentialsFile(profileDir), fn);
}

// Earlier host views could mirror a temporary lock alongside settings.json.
// Remove only pico's own relative link, never a lock held by another writer.
function clearMirroredSettingsLock(host: string) {
  const lock = join(host, "settings.json.lock");
  if (lstatSync(lock, { throwIfNoEntry: false })?.isSymbolicLink() && readlinkSync(lock) === "../agent/settings.json.lock") unlinkSync(lock);
}

// Pi locks settings by the path it opened (realpath: false). A host session
// using the profile symlink therefore holds a different lock on the same file.
export async function withProfileSettingsLock<T>(profileDir: string, fn: () => T): Promise<T> {
  const agent = join(profileDir, "agent");
  assertContainedDir(agent, profileDir);
  return withPiFileLock(join(agent, "settings.json"), () => {
    const host = join(profileDir, ".host-agent");
    if (!lstatSync(host, { throwIfNoEntry: false })) return fn();
    assertContainedDir(host, profileDir);
    clearMirroredSettingsLock(host);
    const alias = join(host, "settings.json");
    return lstatSync(alias, { throwIfNoEntry: false })?.isSymbolicLink() ? withPiFileLock(alias, fn) : fn();
  });
}

/** pi uses a proper-lockfile `<file>.lock` directory for both settings and credentials. */
async function withPiFileLock<T>(file: string, fn: () => T | Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  const deadline = Date.now() + 8000;
  for (;;) {
    if (Date.now() > deadline) throw new Error("Another pi process holds the file lock. Try again.");
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    try {
      const st = lstatSync(lock);
      if (st.isDirectory() && Date.now() - st.mtimeMs > 30_000) rmdirSync(lock);
    } catch {
      /* raced with the owner releasing it */
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  try {
    return await fn();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      /* already released */
    }
  }
}

/** Read-modify-write of the profile credentials under pi's lock. */
export async function updateCredentials(profileDir: string, change: (current: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
  ensureCredentials(profileDir);
  await withCredentialsLock(profileDir, () => {
    const next = change(readCredentials(profileDir));
    writeInPlace(credentialsFile(profileDir), `${JSON.stringify(next, null, 2)}\n`);
  });
}

/** An OAuth entry that expires later than the (existing, OAuth) entry it would replace. */
function isNewerOAuth(candidate: unknown, current: unknown): boolean {
  const c = candidate as { type?: unknown; expires?: unknown } | null;
  const cur = current as { type?: unknown; expires?: unknown } | null;
  if (!c || typeof c !== "object" || !cur || typeof cur !== "object") return false; // removed providers stay removed
  if (c.type !== "oauth" || cur.type !== "oauth" || typeof c.expires !== "number") return false;
  return typeof cur.expires !== "number" || c.expires > cur.expires;
}

/** A JSON value with every command-backed string ("!…") removed (object keys and array items). */
function withoutCommandValues(v: unknown): unknown {
  if (typeof v === "string") return v.trimStart().startsWith("!") ? undefined : v;
  if (Array.isArray(v)) return v.map(withoutCommandValues).filter((x) => x !== undefined);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const y = withoutCommandValues(x);
      if (y !== undefined) out[k] = y;
    }
    return out;
  }
  return v;
}

/** pi resolves values starting with "!" by running them as shell commands. */
function hasCommandValue(v: unknown): boolean {
  if (typeof v === "string") return v.trimStart().startsWith("!");
  if (v && typeof v === "object") return Object.values(v as Record<string, unknown>).some(hasCommandValue);
  return false;
}

// ---------------------------------------------------------------- host-owned provider list

/** Providers the user configured through pico (key editor / sign-in). Host-owned: never mounted. */
export function configuredProvidersFile(profileDir: string): string {
  return join(profileDir, "providers.json");
}

export function configuredProviders(profileDir: string): string[] {
  const file = configuredProvidersFile(profileDir);
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (st?.isSymbolicLink()) return []; // never follow (an imported profile could plant one)
  if (!st) {
    // One-time migration for profiles created before providers.json existed.
    try {
      writeText(file, `${JSON.stringify(Object.keys(readCredentials(profileDir)).sort())}\n`);
    } catch {
      return [];
    }
  }
  const text = readTextNoFollow(file, 64 * 1024);
  try {
    const v = text ? (JSON.parse(text) as unknown) : [];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function setConfiguredProvider(profileDir: string, provider: string, on: boolean): void {
  const set = new Set(configuredProviders(profileDir));
  if (on) set.add(provider);
  else set.delete(provider);
  // Atomic rename: replaces (never writes through) a symlink at that path.
  writeText(configuredProvidersFile(profileDir), `${JSON.stringify([...set].sort())}\n`);
}

// ---------------------------------------------------------------- host-only agent dir

/**
 * pi processes on the host (opt-in host sessions, host fallback) never use the shared,
 * container-writable credentials. They get `<profile>/.host-agent`: relative symlinks to the
 * profile's own (host-owned) agent files plus a host-only `auth.json` created from a validated
 * snapshot of the shared credentials (command-backed values removed). OAuth tokens host pi
 * refreshed are carried back into the shared credentials before each new snapshot.
 */
/**
 * Carry OAuth tokens host pi refreshed (providers that rotate refresh tokens invalidate the old
 * one) back into the shared credentials; with `snapshot`, rewrite the host-only file from them.
 * Called before host and container launches. Removed providers stay removed.
 */
export async function syncHostAuth(profileDir: string, snapshot = false): Promise<void> {
  const hostAuth = join(profileDir, ".host-agent", "auth.json");
  const st = lstatSync(hostAuth, { throwIfNoEntry: false });
  if (st && !st.isFile()) {
    if (!snapshot) return;
    unlinkSync(hostAuth);
  }
  if (!st && !snapshot) return;
  // Lock order: host file, then shared credentials (pi only ever holds one of them).
  await withPiFileLock(hostAuth, () =>
    withCredentialsLock(profileDir, () => {
      const shared = readCredentials(profileDir);
      let changed = false;
      for (const [k, v] of Object.entries(readAuthFile(hostAuth))) {
        if (!hasCommandValue(v) && isNewerOAuth(v, shared[k])) {
          shared[k] = v;
          changed = true;
        }
      }
      if (changed) writeInPlace(credentialsFile(profileDir), `${JSON.stringify(shared, null, 2)}\n`);
      if (!snapshot) return;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(shared)) if (!hasCommandValue(v)) out[k] = v;
      writeInPlace(hostAuth, `${JSON.stringify(out, null, 2)}\n`);
    }),
  );
}

/**
 * Agent dir for pi tooling pico runs on the host by itself (model listing, export — only when
 * podman is unavailable): like `.host-agent`, but `settings.json` is a copy without `npmCommand`
 * (an imported profile's command must never run without a user decision). Shares the host-only
 * credentials of `.host-agent`.
 */
export async function prepareHostToolingDir(profileDir: string): Promise<string> {
  await prepareHostAgentDir(profileDir);
  const agent = join(profileDir, "agent");
  const dir = join(profileDir, ".host-tooling");
  // Rebuilt from scratch every time: nothing in it may come from anywhere but here.
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertContainedDir(dir, profileDir);
  for (const name of readdirSync(agent)) {
    if (name.endsWith(".lock") || name === "auth.json" || name === CREDENTIALS_DIR || name === "settings.json" || name === "models.json") continue;
    symlinkSync(join("..", "agent", name), join(dir, name));
  }
  symlinkSync(join("..", ".host-agent", "auth.json"), join(dir, "auth.json"));
  // Copies (atomic rename, replacing any older link): settings without npmCommand, and both files
  // without "!command" values (pi runs those when it resolves API keys or headers).
  const settings = (withoutCommandValues(readJsonRaw<unknown>(join(agent, "settings.json")) ?? {}) ?? {}) as Record<string, unknown>;
  delete settings.npmCommand;
  writeText(join(dir, "settings.json"), `${JSON.stringify(settings, null, 2)}\n`);
  const models = readJsonRaw<unknown>(join(agent, "models.json"));
  if (models) writeText(join(dir, "models.json"), `${JSON.stringify(withoutCommandValues(models), null, 2)}\n`);
  else rmSync(join(dir, "models.json"), { force: true });
  return dir;
}

export async function prepareHostAgentDir(profileDir: string): Promise<string> {
  ensureCredentials(profileDir);
  const agent = join(profileDir, "agent");
  const host = join(profileDir, ".host-agent");
  mkdirSync(host, { recursive: true, mode: 0o700 });
  assertContainedDir(host, profileDir);
  clearMirroredSettingsLock(host);
  for (const name of readdirSync(agent)) {
    if (name.endsWith(".lock") || name === "auth.json" || name === CREDENTIALS_DIR) continue;
    const link = join(host, name);
    const st = lstatSync(link, { throwIfNoEntry: false });
    if (name === "settings.json" && st?.isFile()) await withPiFileLock(link, () => syncHostCompaction(profileDir, link));
    if (st && !st.isSymbolicLink()) continue; // a host-side file pi created itself (e.g. caches)
    if (!st) symlinkSync(join("..", "agent", name), link);
  }
  const hostAuth = join(host, "auth.json");
  if (lstatSync(hostAuth, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(hostAuth);
  await syncHostAuth(profileDir, true);
  return host;
}

export function modelsVersion(agentDir: string): string {
  const st = lstatSync(join(agentDir, "models.json"), { throwIfNoEntry: false });
  return st ? `${st.ino}:${st.ctimeMs}:${st.size}` : "";
}

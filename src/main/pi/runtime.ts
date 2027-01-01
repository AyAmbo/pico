import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdtempSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RuntimeInfo } from "@shared/ipc";
import { readJsonRaw, writeJson, writeText } from "../core/json-store";
import { assertContainedDir } from "../core/safe-fs";
import { logger } from "../core/log";
import { run, type RunResult } from "../core/proc";

const log = logger("runtime");
export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

export function isPiVersion(v: unknown): v is string {
  return typeof v === "string" && v.length <= 50 && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(v);
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export interface PiRuntimeOptions {
  runtimeDir: string;
  binDir: string;
  resourcesDir: string;
  /** Electron (or node) executable used as node via ELECTRON_RUN_AS_NODE */
  execPath: string;
  customPiPath: () => string | null;
}

/**
 * Manages the pi installation used by pico:
 *   runtime/pi/<version>/node_modules/@earendil-works/pi-coding-agent  (immutable per version)
 *   runtime/active.json  { version }
 *   runtime/bin/{node,pnpm}  shims for portable host tooling
 */
export class PiRuntime {
  // Keep runtime trees handed out to sessions intact for the rest of this app run.
  private readonly mounted = new Set<string>();
  private latestCache: { at: number; version: string | null } | null = null;

  constructor(private readonly o: PiRuntimeOptions) {
    mkdirSync(join(o.runtimeDir, "pi"), { recursive: true });
  }

  get versionsDir(): string {
    return join(this.o.runtimeDir, "pi");
  }

  /** AppImage uses a different temporary mount at each launch. Give Podman a stable read-only
   * source so relaunching pico can reuse the session's writable layer and installed packages.
   * Host sessions always load the bundled code directly. */
  bridgeDir(container: boolean): string {
    const bundled = join(this.o.resourcesDir, "bridge");
    if (!container || !process.env.APPIMAGE) return bundled;
    const dir = join(this.o.runtimeDir, "bridge");
    mkdirSync(dir, { recursive: true });
    assertContainedDir(dir, this.o.runtimeDir);
    for (const file of [
      "pico-bridge.js",
      "session.mjs",
      "mcp.mjs",
      "mcp-client.mjs",
      "mcp-service.mjs",
      "session-ui.mjs",
      "queue.mjs",
      "app-tools.mjs",
      "side-agent.mjs",
      "model-provider.js",
      "model-errors.mjs",
      "model-service.mjs",
      "child-provider.js",
    ]) {
      writeText(join(dir, file), readFileSync(join(bundled, file), "utf8"));
    }
    return dir;
  }

  /** Node environment for running JS with the Electron binary. */
  nodeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { ...process.env, ELECTRON_RUN_AS_NODE: "1", PATH: `${this.o.binDir}:${process.env.PATH ?? ""}`, ...extra };
  }

  get nodeBin(): string {
    return join(this.o.binDir, "node");
  }

  installer(): string {
    return join(this.o.resourcesDir, "installer", "pnpm");
  }

  /** (Re)write node/pnpm shims — the AppImage mount path changes every launch. */
  writeShims(): void {
    mkdirSync(this.o.binDir, { recursive: true });
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const node = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(this.o.execPath)} "$@"\n`;
    writeFileSync(this.nodeBin, node);
    chmodSync(this.nodeBin, 0o755);
    // Remove the obsolete launcher in pico's private shim directory on upgrade.
    rmSync(join(this.o.binDir, "npm"), { force: true });
    const pnpm = join(this.o.binDir, "pnpm");
    writeFileSync(pnpm, `#!/bin/sh\nexec ${q(this.installer())} "$@"\n`);
    chmodSync(pnpm, 0o755);
  }

  private intact(root: string, version: string) {
    const dir = join(root, "node_modules", PI_PACKAGE);
    const pkg = readJsonRaw<{ version: string; name: string; bin?: string | { pi?: string } }>(join(dir, "package.json"));
    const bin = typeof pkg?.bin === "string" ? pkg.bin : pkg?.bin?.pi;
    return (
      pkg?.name === PI_PACKAGE &&
      pkg.version === version &&
      !!bin &&
      [bin, "dist/index.js", "dist/extensions/index.js"].every((file) => {
        const st = lstatSync(join(dir, file), { throwIfNoEntry: false });
        return st?.isFile() && st.size > 0;
      })
    );
  }

  installedVersions(): string[] {
    try {
      return readdirSync(this.versionsDir)
        .filter((v) => isPiVersion(v) && this.intact(this.versionRoot(v), v))
        .sort(compareVersions)
        .reverse();
    } catch {
      return [];
    }
  }

  activeVersion(): string | null {
    const a = readJsonRaw<{ version: string }>(join(this.o.runtimeDir, "active.json"));
    const installed = this.installedVersions();
    if (a?.version && installed.includes(a.version)) return a.version;
    return installed[0] ?? null;
  }

  packageDirFor(version: string): string {
    return join(this.versionsDir, version, "node_modules", ...PI_PACKAGE.split("/"));
  }

  /** Root dir mounted into containers for a version (contains node_modules). */
  versionRoot(version: string): string {
    return join(this.versionsDir, version);
  }

  /** Active pi package dir (custom path wins). */
  packageDir(): string | null {
    const custom = this.o.customPiPath();
    if (custom && existsSync(join(custom, "package.json"))) return custom;
    const v = this.activeVersion();
    return v ? this.packageDirFor(v) : null;
  }

  /** Template sessions mount the installed versions read-only and select pi
   * at exec time. Keep the original single-version mount for older sessions. */
  mountSpec(stableRoot = false): { hostRoot: string; packageRel: string; version: string } | null {
    const custom = this.o.customPiPath();
    if (custom && existsSync(join(custom, "package.json"))) {
      return { hostRoot: custom, packageRel: ".", version: this.packageVersion(custom) ?? "custom" };
    }
    const v = this.activeVersion();
    if (!v) return null;
    this.mounted.add(v);
    const pkg = join("node_modules", PI_PACKAGE);
    return stableRoot ? { hostRoot: this.versionsDir, packageRel: join(v, pkg), version: v } : { hostRoot: this.versionRoot(v), packageRel: pkg, version: v };
  }

  packageVersion(dir: string): string | null {
    try {
      return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { version?: string }).version ?? null;
    } catch {
      return null;
    }
  }

  cliPath(): string | null {
    const dir = this.packageDir();
    if (!dir) return null;
    const pj = readJsonRaw<{ bin?: Record<string, string> | string }>(join(dir, "package.json"));
    const bin = typeof pj?.bin === "string" ? pj.bin : (pj?.bin?.pi ?? "dist/bundle/cli.js");
    return join(dir, bin);
  }

  info(): RuntimeInfo {
    const custom = this.o.customPiPath();
    const dir = this.packageDir();
    return {
      activeVersion: dir ? this.packageVersion(dir) : null,
      installedVersions: this.installedVersions(),
      latestVersion: this.latestCache?.version ?? null,
      source: custom && dir === custom ? "custom" : dir ? "managed" : "missing",
      piPath: dir,
    };
  }

  /** Install only the bundled, build-time archive, never a downloaded file or a profile archive. */
  async seedIfNeeded(): Promise<void> {
    const installed = this.installedVersions();
    // Packaged builds ship resources/pi-seed; development uses build/pi-seed (scripts/seed-pi.mjs).
    const seedRoot = [join(this.o.resourcesDir, "pi-seed"), join(this.o.resourcesDir, "..", "build", "pi-seed")].find((p) => existsSync(p)) ?? "";
    if (!seedRoot) {
      log.warn("no bundled pi seed found");
      return;
    }
    const archive = readdirSync(seedRoot).find((name) => name.endsWith(".tar") && isPiVersion(name.slice(0, -4)));
    if (!archive) throw Error("Missing bundled pi archive. Rebuild the pi seed.");
    const version = archive.slice(0, -4);
    if (installed.length) {
      const lock = join(this.versionRoot(version), "package-lock.json");
      const marker = join(seedRoot, version + ".sha256");
      // Only a bundled seed carries this lockfile. Never overwrite a pi
      // version selected by the user or a pnpm installation.
      if (this.activeVersion() !== version || !existsSync(lock) || !existsSync(marker)) return;
      if (createHash("sha256").update(readFileSync(lock)).digest("hex") === readFileSync(marker, "utf8").trim()) return;
    }
    log.info(`seeding pi ${version}`);
    // Never merge with files from an interrupted installation or expose a
    // partial runtime to a worker. Cleanup only pico's own staging folders.
    for (const name of readdirSync(this.o.runtimeDir)) {
      if (/^\.pico-seed-[a-zA-Z0-9]{6}$/.test(name)) await rm(join(this.o.runtimeDir, name), { recursive: true, force: true });
    }
    const stage = await mkdtemp(join(this.o.runtimeDir, ".pico-seed-"));
    try {
      const r = await run("tar", ["--no-same-owner", "-xf", join(seedRoot, archive), "-C", stage], {
        env: { ...process.env, TAR_OPTIONS: "" },
        timeoutMs: 180_000,
      });
      if (r.code !== 0) throw Error("Could not unpack pi. Check tar, available space and support for symbolic links. " + r.stderr.slice(-360));
      if (!this.intact(stage, version)) throw Error("The bundled pi version is incomplete.");
      this.publish(stage, version);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }

  activate(version: string): void {
    if (!this.installedVersions().includes(version)) throw new Error(`pi ${version} is not installed`);
    writeJson(join(this.o.runtimeDir, "active.json"), { version });
  }

  async latestVersion(force = false): Promise<string | null> {
    if (!force && this.latestCache && Date.now() - this.latestCache.at < 10 * 60_000) return this.latestCache.version;
    try {
      const res = await fetch(`https://registry.npmjs.org/${PI_PACKAGE.replace("/", "%2f")}/latest`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { version?: string };
      this.latestCache = { at: Date.now(), version: isPiVersion(body.version) ? body.version : null };
    } catch (err) {
      log.warn("latest version check failed", err);
      this.latestCache = { at: Date.now(), version: null };
    }
    return this.latestCache.version;
  }

  /** Both renames are local to the portable runtime. Undo publication if the active pointer cannot be written. */
  publish(stage: string, version: string): void {
    const dest = this.versionRoot(version);
    if (!this.intact(stage, version)) throw Error("The new pi installation is incomplete.");
    if (this.mounted.has(version)) throw Error("Restart pico before repairing a pi version used in this run.");
    const backup = existsSync(dest) ? mkdtempSync(join(this.o.runtimeDir, ".pico-repair-")) : null;
    const old = backup ? join(backup, "old") : null;
    if (old) renameSync(dest, old);
    try {
      renameSync(stage, dest);
      try {
        this.activate(version);
      } catch (error) {
        renameSync(dest, stage);
        throw error;
      }
    } catch (error) {
      if (old) renameSync(old, dest);
      throw error;
    }
    if (backup) void rm(backup, { recursive: true, force: true }).catch((err) => log.warn("Could not clean repair backup", err));
  }

  /** Preserve rollback even after an update from an older, manually selected version. */
  async prune(previous: string | null): Promise<void> {
    const versions = this.installedVersions();
    const keep = new Set([...versions.slice(0, 3), this.activeVersion(), previous, ...this.mounted]);
    for (const v of versions) if (!keep.has(v)) await rm(this.versionRoot(v), { recursive: true, force: true });
  }

  changelog(): string {
    const dir = this.packageDir();
    if (!dir) return "";
    try {
      return readFileSync(join(dir, "CHANGELOG.md"), "utf8");
    } catch {
      return "";
    }
  }

  /** Run the out-of-process pi helper. */
  async helper<T>(command: string, args: unknown, timeoutMs = 120_000): Promise<T> {
    const dir = this.packageDir();
    if (!dir) throw new Error("pi runtime is not installed");
    const script = join(this.o.resourcesDir, "helper", "pi-helper.mjs");
    const res = await run(this.o.execPath, [script, dir, command, JSON.stringify(args)], { env: this.nodeEnv(), timeoutMs });
    const line = res.stdout.trim().split("\n").pop() ?? "";
    let parsed: { ok: boolean; result?: T; error?: string } | null = null;
    try {
      parsed = JSON.parse(line) as { ok: boolean; result?: T; error?: string };
    } catch {
      parsed = null;
    }
    if (!parsed) throw new Error(`pi helper failed: ${res.stderr.slice(-500) || "no output"}`);
    if (!parsed.ok) throw new Error(parsed.error ?? "pi helper error");
    return parsed.result as T;
  }

  /** Run the pi CLI on the host (package management, auth). */
  async cli(args: string[], env: Record<string, string>, onLog?: (s: string) => void, timeoutMs = 10 * 60_000, cwd?: string): Promise<RunResult> {
    const cli = this.cliPath();
    if (!cli) throw new Error("pi runtime is not installed");
    return run(this.o.execPath, [cli, ...args], { env: this.nodeEnv(env), timeoutMs, onStdout: onLog, onStderr: onLog, cwd });
  }
}

import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { RuntimeInfo } from "@shared/ipc";
import { readJsonRaw, writeJson, writeText } from "../core/json-store";
import { assertContainedDir } from "../core/safe-fs";
import { logger } from "../core/log";
import { run, type RunResult } from "../core/proc";

const log = logger("runtime");
export const PI_PACKAGE = "@earendil-works/pi-coding-agent";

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
 *   runtime/bin/{node,npm}  shims running Electron as node
 */
export class PiRuntime {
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
    writeText(join(dir, "pico-bridge.js"), readFileSync(join(bundled, "pico-bridge.js"), "utf8"));
    return dir;
  }

  /** Node environment for running JS with the Electron binary. */
  nodeEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return { ...process.env, ELECTRON_RUN_AS_NODE: "1", PATH: `${this.o.binDir}:${process.env.PATH ?? ""}`, ...extra };
  }

  get nodeBin(): string {
    return join(this.o.binDir, "node");
  }

  get npmBin(): string {
    return join(this.o.binDir, "npm");
  }

  /** (Re)write node/npm shims — the AppImage mount path changes every launch. */
  writeShims(): void {
    mkdirSync(this.o.binDir, { recursive: true });
    const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
    const node = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${q(this.o.execPath)} "$@"\n`;
    writeFileSync(this.nodeBin, node);
    chmodSync(this.nodeBin, 0o755);
    const npmCli = this.findNpmCli();
    const npm = npmCli
      ? `#!/bin/sh\nexec ${q(this.nodeBin)} ${q(npmCli)} "$@"\n`
      : '#!/bin/sh\necho "pico: npm is missing from this build. Reinstall pico and try again." >&2\nexit 127\n';
    writeFileSync(this.npmBin, npm);
    chmodSync(this.npmBin, 0o755);
  }

  private findNpmCli(): string | null {
    // Packaged npm lives outside ASAR with its own vendored dependencies.
    const bundled = join(this.o.resourcesDir, "npm", "bin", "npm-cli.js");
    if (existsSync(bundled)) return bundled;
    try {
      // npm exports its manifest, but it does not export its CLI as a module subpath.
      const manifest = createRequire(import.meta.url).resolve("npm/package.json");
      const cli = join(dirname(manifest), "bin", "npm-cli.js");
      return existsSync(cli) ? cli : null;
    } catch {
      return null;
    }
  }

  installedVersions(): string[] {
    try {
      return readdirSync(this.versionsDir)
        .filter((v) => !v.endsWith(".staging") && existsSync(this.packageDirFor(v)))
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

  /** Root to mount in containers + relative path of the package inside it. */
  mountSpec(): { hostRoot: string; packageRel: string; version: string } | null {
    const custom = this.o.customPiPath();
    if (custom && existsSync(join(custom, "package.json"))) {
      return { hostRoot: custom, packageRel: ".", version: this.packageVersion(custom) ?? "custom" };
    }
    const v = this.activeVersion();
    if (!v) return null;
    return { hostRoot: this.versionRoot(v), packageRel: join("node_modules", ...PI_PACKAGE.split("/")), version: v };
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

  /** Copy the pi bundled with the app into the runtime dir on first start. */
  seedIfNeeded(): void {
    if (this.installedVersions().length) return;
    // Packaged builds ship resources/pi-seed; development uses build/pi-seed (scripts/seed-pi.mjs).
    const seedRoot = [join(this.o.resourcesDir, "pi-seed"), join(this.o.resourcesDir, "..", "build", "pi-seed")].find((p) => existsSync(p)) ?? "";
    if (!seedRoot) {
      log.warn("no bundled pi seed found");
      return;
    }
    for (const v of readdirSync(seedRoot)) {
      const src = join(seedRoot, v);
      const dest = join(this.versionsDir, v);
      if (existsSync(dest)) continue;
      log.info(`seeding pi ${v}`);
      cpSync(src, `${dest}.staging`, { recursive: true, verbatimSymlinks: true });
      renameSync(`${dest}.staging`, dest);
    }
    const first = this.installedVersions()[0];
    if (first) this.activate(first);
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
      this.latestCache = { at: Date.now(), version: body.version ?? null };
    } catch (err) {
      log.warn("latest version check failed", err);
      this.latestCache = { at: Date.now(), version: null };
    }
    return this.latestCache.version;
  }

  /** Install a version into an immutable dir (staged), then activate it. */
  async install(version: string, onLog: (line: string) => void): Promise<RunResult> {
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version) || version.length > 50) throw new Error("Invalid pi version");
    const dest = join(this.versionsDir, version);
    if (existsSync(this.packageDirFor(version))) {
      this.activate(version);
      return { code: 0, stdout: "already installed", stderr: "", timedOut: false };
    }
    const staging = `${dest}.staging`;
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, "package.json"), JSON.stringify({ name: "pico-pi-runtime", private: true }));
    const res = await run(
      this.npmBin,
      ["install", "--prefix", staging, "--ignore-scripts", "--no-audit", "--no-fund", "--omit=dev", `${PI_PACKAGE}@${version}`],
      {
        env: this.nodeEnv({ npm_config_update_notifier: "false" }),
        timeoutMs: 15 * 60_000,
        onStdout: onLog,
        onStderr: onLog,
      },
    );
    if (res.code !== 0 || !existsSync(join(staging, "node_modules", ...PI_PACKAGE.split("/")))) {
      rmSync(staging, { recursive: true, force: true });
      return { ...res, code: res.code || 1 };
    }
    renameSync(staging, dest);
    this.activate(version);
    return res;
  }

  /** Remove old versions, keeping the active one and the previous one (rollback). */
  prune(keep = 2): void {
    const active = this.activeVersion();
    const versions = this.installedVersions();
    const keepSet = new Set(versions.slice(0, keep));
    if (active) keepSet.add(active);
    for (const v of versions) if (!keepSet.has(v)) rmSync(join(this.versionsDir, v), { recursive: true, force: true });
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

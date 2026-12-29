// Runs pi tooling that reads profile-controlled configuration (package resolution, model
// listing, export, transcript branching, package management) inside a throwaway container,
// with an explicit host-mode fallback when Podman is unavailable. Package installs can run code.
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TaskProgress } from "@shared/types";
import { logger } from "../core/log";
import { assertContainedDir, isInside } from "../core/safe-fs";
import { prepareHostToolingDir } from "./credentials";
import { run, type RunResult } from "../core/proc";
import type { ImageService } from "../container/image";
import type { Podman } from "../container/podman";
import type { PiRuntime } from "./runtime";

const log = logger("sandbox");

export const SANDBOX_AGENT = "/pico/agent";
export const SANDBOX_WORK = "/pico/work";

// Limit the npm compatibility shim to pi package management. Keep extension trees
// portable across host/container paths, and never let a package select another pnpm.
function packageEnv(helper: string, path: string, store: string): Record<string, string> {
  return {
    PATH: `${helper}/installer:${path}`,
    PNPM_CONFIG_NODE_LINKER: "hoisted",
    PNPM_CONFIG_PACKAGE_IMPORT_METHOD: "copy",
    PNPM_CONFIG_PREFER_SYMLINKED_EXECUTABLES: "false",
    PNPM_CONFIG_STORE_DIR: store,
    PNPM_CONFIG_IGNORE_SCRIPTS: "true",
    PNPM_CONFIG_IGNORE_PNPMFILE: "true",
    PNPM_CONFIG_PM_ON_FAIL: "ignore",
    PNPM_CONFIG_RUNTIME_ON_FAIL: "ignore",
    PNPM_CONFIG_AUTO_INSTALL_PEERS: "false",
    PNPM_CONFIG_STRICT_PEER_DEPENDENCIES: "false",
  };
}

export interface SandboxOptions {
  /** Network for this run: "none" (default) or the configured backend */
  network?: boolean;
  /** Mount the agent dir read-write (package management) instead of copy-on-write */
  writableAgent?: boolean;
  /** Host dir mounted read-write at /pico/work */
  workDir?: string;
  /** Run with the agent dir as working directory (relative package paths resolve there) */
  cwdAgent?: boolean;
  timeoutMs?: number;
  onLog?: (s: string) => void;
  env?: Record<string, string>;
}

export class Sandbox {
  constructor(
    private readonly podman: Podman,
    private readonly images: ImageService,
    private readonly runtime: PiRuntime,
    private readonly resourcesDir: string,
    private readonly allowHost: () => boolean,
    private readonly networkBackend: () => Promise<string>,
    private readonly progress: (p: TaskProgress) => void,
    private readonly tmpRoot: string,
  ) {}

  /** Build the runtime image if needed (with progress). */
  async ensureImage(): Promise<string> {
    const tag = this.images.tag();
    if (await this.podman.imageExists(tag)) return tag;
    const task: TaskProgress = {
      id: "image-build",
      title: "Building the pico container image",
      state: "running",
      message: "This happens once and needs internet access.",
    };
    this.progress(task);
    let tail = "";
    const r = await this.images.build(await this.networkBackend(), (s) => {
      tail = (tail + s).slice(-4000);
      this.progress({ ...task, log: tail });
    });
    this.progress({ ...task, state: r.ok ? "done" : "error", message: r.ok ? "Image ready" : "Image build failed", log: r.log.slice(-4000) });
    if (!r.ok) throw new Error(`Building the container image failed:\n${r.log.slice(-1500)}`);
    return tag;
  }

  /** Whether the containerized path can be used (otherwise the host path, if allowed). */
  async available(): Promise<boolean> {
    return (await this.podman.info()).available && !!this.runtime.mountSpec();
  }

  tempDir(prefix: string): string {
    return mkdtempSync(join(this.tmpRoot, `${prefix}-`));
  }

  /** Run `node <args>` with pi's runtime mounted, in a throwaway container. */
  private async runNode(profileDir: string, nodeArgs: (mount: { runtime: string }) => string[], o: SandboxOptions): Promise<RunResult> {
    const spec = this.runtime.mountSpec();
    if (!spec) throw new Error("The pi runtime is not installed.");
    const tag = await this.ensureImage();
    const agentDir = join(profileDir, "agent");
    assertContainedDir(agentDir, profileDir);
    if (existsSync(join(agentDir, "credentials"))) assertContainedDir(join(agentDir, "credentials"), profileDir);
    const args = ["run", "--rm", "-i", "--security-opt", "label=disable", "--network", o.network ? await this.networkBackend() : "none"];
    if (o.writableAgent) args.push("--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=128", "--memory=1g", "--cpus=2");
    args.push("-v", `${agentDir}:${SANDBOX_AGENT}:${o.writableAgent ? "rw" : "O"}`);
    const creds = join(agentDir, "credentials");
    if (existsSync(creds)) {
      // The extension installer has network access but doesn't need model credentials.
      if (o.writableAgent) args.push("--tmpfs", `${SANDBOX_AGENT}/credentials:rw,noexec,nosuid,nodev,mode=0700`);
      // Other commands take a shared credentials lock even for read-only queries.
      else args.push("-v", `${creds}:${SANDBOX_AGENT}/credentials:rw`);
    }
    args.push("-v", `${spec.hostRoot}:/pico/runtime:ro`, "-v", `${join(this.resourcesDir, "helper")}:/pico/helper:ro`);
    if (o.workDir) args.push("-v", `${o.workDir}:${SANDBOX_WORK}:rw`);
    const env = {
      PI_CODING_AGENT_DIR: SANDBOX_AGENT,
      PI_SKIP_VERSION_CHECK: "1",
      HOME: "/tmp",
      ...(o.writableAgent ? packageEnv("/pico/helper", "/usr/local/bin:/usr/bin:/bin", "/tmp/pico-store") : {}),
      ...(o.network ? {} : { PI_OFFLINE: "1" }),
      ...o.env,
    };
    for (const [k, v] of Object.entries(env)) args.push("-e", `${k}=${v}`);
    args.push(
      "-w",
      o.cwdAgent ? SANDBOX_AGENT : "/tmp",
      "--entrypoint",
      "node",
      tag,
      ...nodeArgs({ runtime: `/pico/runtime/${spec.packageRel}`.replace(/\/\.$/, "") }),
    );
    return this.podman.exec(args, { timeoutMs: o.timeoutMs ?? 120_000, onLog: o.onLog });
  }

  /** Run a pi-helper command; container paths in the result are left to the caller to map. */
  async helper<T>(profileDir: string, command: string, argsFor: (dirs: { agent: string; work: string }) => unknown, o: SandboxOptions = {}): Promise<T> {
    if (await this.available()) {
      const r = await this.runNode(
        profileDir,
        (m) => ["/pico/helper/pi-helper.mjs", m.runtime, command, JSON.stringify(argsFor({ agent: SANDBOX_AGENT, work: SANDBOX_WORK }))],
        o,
      );
      return parseHelper<T>(r);
    }
    if (!this.allowHost()) throw new Error("Podman is required for this (or enable host sessions in Settings).");
    return this.runtime.helper<T>(command, argsFor({ agent: join(profileDir, "agent"), work: o.workDir ?? "" }));
  }

  /** Run the pi CLI for a profile. */
  async pi(profileDir: string, piArgs: string[], o: SandboxOptions = {}): Promise<RunResult> {
    if (await this.available()) {
      const cliRel = (this.runtime.cliPath() ?? "").slice((this.runtime.packageDir() ?? "").length + 1) || "dist/bundle/cli.js";
      return this.runNode(profileDir, (m) => [`${m.runtime}/${cliRel}`, ...piArgs], o);
    }
    if (!this.allowHost()) throw new Error("Podman is required for this (or enable host sessions in Settings).");
    log.info("podman unavailable — running pi on the host (host sessions are enabled)");
    // Package management (an explicit user action) uses the profile's own agent dir; everything
    // else gets the sanitized tooling dir and an empty working directory (no project settings).
    const toolingDir = o.writableAgent ? join(profileDir, "agent") : await prepareHostToolingDir(profileDir);
    const env: Record<string, string> = {
      ...(o.writableAgent ? packageEnv(join(this.resourcesDir, "helper"), this.runtime.nodeEnv().PATH!, join(this.tmpRoot, "pnpm-store")) : {}),
      PI_CODING_AGENT_DIR: toolingDir,
      PI_SKIP_VERSION_CHECK: "1",
      ...(o.network ? {} : { PI_OFFLINE: "1" }),
    };
    // Background tooling on the host never loads the profile's extensions (an imported profile's
    // code must not run unsandboxed without an explicit user action such as a package install).
    const args = o.writableAgent ? piArgs : ["--no-extensions", ...piArgs];
    return this.runtime.cli(
      args.map((a) => (o.workDir ? a.replaceAll(SANDBOX_WORK, o.workDir) : a)),
      env,
      o.onLog,
      o.timeoutMs,
      o.cwdAgent ? join(profileDir, "agent") : this.tempDir("cwd"),
    );
  }

  /** Copy a (verified) file into a fresh work dir for sandboxed processing. */
  stage(prefix: string, files: Record<string, string>): string {
    const dir = this.tempDir(prefix);
    for (const [name, src] of Object.entries(files)) cpSync(src, join(dir, name), { dereference: false });
    return dir;
  }

  cleanup(dir: string): void {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseHelper<T>(r: RunResult): T {
  const line = r.stdout.trim().split("\n").pop() ?? "";
  let parsed: { ok: boolean; result?: T; error?: string } | null = null;
  try {
    parsed = JSON.parse(line) as { ok: boolean; result?: T; error?: string };
  } catch {
    parsed = null;
  }
  if (!parsed) throw new Error(`pi helper failed: ${r.stderr.slice(-500) || "no output"}`);
  if (!parsed.ok) throw new Error(parsed.error ?? "pi helper error");
  return parsed.result as T;
}

/** Map a sandbox path below the agent dir back to the host (host-fallback paths pass through). */
export function hostAgentPath(profileDir: string, p: string): string | null {
  if (p.startsWith("builtin:")) return p;
  if (p === SANDBOX_AGENT || p.startsWith(`${SANDBOX_AGENT}/`)) return join(profileDir, "agent", p.slice(SANDBOX_AGENT.length + 1));
  const agentDir = join(profileDir, "agent");
  return isInside(p, agentDir) ? p : null;
}

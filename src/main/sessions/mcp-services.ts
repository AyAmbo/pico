import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { assertContainedDir } from "../core/safe-fs";
import { modelChannel } from "./session-files";
import type { LaunchInput, LaunchPlan } from "./launch";

// Each companion gets only its socket directory, the bridge, the pinned image
// and the worker's existing network namespace. No workspace or model credentials.
export function companionArgs(plan: LaunchPlan, input: LaunchInput, networkFiles: string[], channel: string) {
  const c = input.container;
  const hosts = plan.network?.workerHosts?.path;
  // Follow the worker's host mappings. The model helper may also resolve
  // private model endpoints the user did not share with this session.
  const files = networkFiles.map((v) => (hosts && v.endsWith(":/etc/hosts:ro") ? hosts + ":/etc/hosts:ro" : v));
  return [
    "run",
    "--rm",
    "-i",
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--security-opt",
    "label=disable",
    "--label",
    "pico.mcp-for=" + plan.containerName,
    "--network",
    "container:" + plan.containerName,
    ...(files.length ? ["--no-hosts", ...files] : []),
    ...(input.execUser ? ["--user", input.execUser] : []),
    ...(c.cpus ? ["--cpus", String(c.cpus)] : []),
    ...(c.memoryMb ? ["--memory", String(c.memoryMb) + "m"] : []),
    ...(c.pidsLimit ? ["--pids-limit", String(c.pidsLimit)] : []),
    "-v",
    channel + ":/channel:rw",
    "-v",
    input.bridgeDirHost + ":/bridge:ro",
    "-e",
    "HOME=/tmp",
    "--workdir",
    "/tmp",
    "--entrypoint",
    "/usr/local/bin/node",
    input.image,
    "/bridge/mcp-service.mjs",
  ];
}
type Companion = { child: ChildProcessWithoutNullStreams; ready: Promise<void>; stopped: Promise<void> };

export class McpServices {
  private children = new Map<string, Companion>();
  private launch = new Map<string, () => Promise<void>>();
  private closing?: Promise<void>;

  async start(bin: string, plan: LaunchPlan, input: LaunchInput, files: string[], onExit: (name: string) => void) {
    if (this.closing) return;
    for (const entry of input.mcp?.entries ?? []) {
      if (entry.kind !== "managed") continue;
      this.launch.set(entry.name, async () => {
        const active = this.children.get(entry.id);
        if (active) return active.ready;
        const parent = modelChannel(input.paths);
        const hosts = plan.network?.workerHosts?.path;
        if (hosts && !lstatSync(hosts, { throwIfNoEntry: false })?.isFile()) throw Error("MCP network configuration is unavailable.");
        const channel = join(parent, entry.id);
        assertContainedDir(parent, input.paths.dir);
        mkdirSync(channel, { recursive: true, mode: 0o700 });
        assertContainedDir(channel, parent);
        const child = spawn(bin, companionArgs(plan, input, files, channel), { stdio: ["pipe", "pipe", "pipe"] });
        child.stdin.on("error", () => {});
        child.stderr.resume();
        const stopped = new Promise<void>((resolve) => {
          child.once("close", () => {
            this.children.delete(entry.id);
            if (!this.closing) onExit(entry.name);
            resolve();
          });
        });
        const ready = new Promise<void>((resolve, reject) => {
          const fail = () => {
            clearTimeout(timer);
            reject(Error("The separate MCP container could not start."));
          };
          const timer = setTimeout(() => {
            child.kill("SIGTERM");
            fail();
          }, 15000);
          child.once("error", fail);
          child.once("close", fail);
          child.stdout.once("data", () => {
            clearTimeout(timer);
            child.off("close", fail);
            resolve();
          });
          child.stdin.write(JSON.stringify({ command: entry.command, args: entry.args, cwd: entry.cwd, env: entry.values }) + "\n");
        });
        this.children.set(entry.id, { child, ready, stopped });
        await ready;
      });
    }
    // A broken companion must not take the whole session down. Pi reports
    // individual failed connections when opening their sockets.
    await Promise.allSettled([...this.launch.values()].map((start) => start()));
  }

  // Only a previously selected companion can be recreated. The renderer
  // never supplies the command, network, credentials or container identity.
  async ensure(name: string) {
    if (this.closing) throw Error("Session is stopping.");
    await this.launch.get(name)?.();
  }
  close() {
    if (!this.closing) {
      this.launch.clear();
      this.closing = Promise.all(
        [...this.children.values()].map(async ({ child, stopped }) => {
          const timer = setTimeout(() => child.kill("SIGTERM"), 3000);
          child.stdin.end();
          await stopped;
          clearTimeout(timer);
        }),
      ).then(() => {});
    }
    return this.closing;
  }
}

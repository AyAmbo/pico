import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { readTextNoFollow } from "../core/safe-fs";
import type { ModelAccess, PiModel } from "@shared/types";
import type { Podman } from "../container/podman";
import type { LaunchInput, LaunchPlan } from "./launch";
import { modelChannel } from "./session-files";
import { McpServices } from "./mcp-services";

type Reply = { id: number; primary?: string; models: PiModel[]; error?: string };
export function providerConfig(root: string, env: Record<string, string>) {
  const config = readTextNoFollow(join(root, "models.json"), 2_000_001) ?? '{"providers":{}}';
  const variables: Record<string, string> = Object.create(null);
  const include = (name: string) => {
    if (!/^(?:NODE_|LD_|BASH_|PI_|PICO_|PATH$|HOME$|SHELL$|ENV$|SSL_|DYLD_)/.test(name) && Object.hasOwn(env, name)) variables[name] = env[name]!;
  };
  for (const name of Object.keys(env)) if (/(?:_API_KEY|_AUTH_TOKEN|_OAUTH_TOKEN|_ACCESS_KEY_ID|_SECRET_ACCESS_KEY|_SESSION_TOKEN)$/.test(name)) include(name);
  // Resolve only configured references. Container variables such as PATH and
  // NODE_OPTIONS must never control the trusted process.
  const visit = (v: unknown) => {
    if (typeof v === "string") {
      for (const match of v.matchAll(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g)) include(match[1]!);
    } else if (v && typeof v === "object") for (const child of Object.values(v)) visit(child);
  };
  try {
    visit(JSON.parse(config));
  } catch {
    throw Error("Cannot read models.json. Check the provider configuration.");
  }
  return { config, variables };
}
export function serviceArgs(plan: LaunchPlan, input: LaunchInput, networkFiles: string[]) {
  const agent = input.agentDirHost;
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
    "pico.models-for=" + plan.containerName,
    "--network",
    "container:" + plan.containerName,
    ...(networkFiles.length ? ["--no-hosts", ...networkFiles] : []),
    ...(input.execUser ? ["--user", input.execUser] : []),
    "-v",
    join(agent, "credentials") + ":/credentials:rw",
    "-v",
    input.piRoot + ":/runtime:ro",
    "-v",
    input.bridgeDirHost + ":/bridge:ro",
    "-v",
    modelChannel(input.paths) + ":/channel:rw",
    "-e",
    "HOME=/tmp",
    "-e",
    "PI_CODING_AGENT_DIR=/tmp/agent",
    "-e",
    "PI_SKIP_VERSION_CHECK=1",
    "--entrypoint",
    "/usr/local/bin/node",
    input.helperImage ?? input.image,
    "/bridge/model-service.mjs",
    join("/runtime", input.piPackageRel),
  ];
}
export class ModelService {
  private readonly companions = new McpServices();
  catalog: PiModel[] = [];
  primary?: string;
  private next = 0;
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<number, (reply?: Reply) => void>();
  private stopped?: Promise<void>;
  constructor(private readonly podman: Podman) {}
  async start(
    bin: string,
    plan: LaunchPlan,
    input: LaunchInput,
    current?: string,
    access?: ModelAccess,
    valid = () => true,
    onExit: (name: string) => void = () => {},
  ) {
    const net = plan.network;
    const files = net ? await this.podman.networkFiles(net.name, net.dnsDisabled, net.resolverPath) : [];
    if (!valid()) return;
    const data = providerConfig(input.agentDirHost, input.container.env);
    for (const name of Object.keys(data.variables)) delete plan.env[name];
    const child = (this.child = spawn(bin, serviceArgs(plan, input, files), { stdio: ["pipe", "pipe", "pipe"] }));
    this.stopped = new Promise<void>((resolve) => {
      child.once("close", () => {
        for (const resolve of this.pending.values()) resolve();
        resolve();
      });
    });
    child.stdin.on("error", () => {});
    child.stderr.resume(); // No provider errors, headers or configuration in logs.
    child.on("error", () => child.stdin.destroy());
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const reply = JSON.parse(line) as Reply;
        if (reply.error && !reply.id) {
          for (const resolve of this.pending.values()) resolve(reply);
        } else this.pending.get(reply.id)?.(reply);
      } catch {
        /* Only the helper's control replies are meaningful. */
      }
    });
    await this.request({ type: "start", ...data, current, access });
    if (this.child === child && valid()) await this.companions.start(bin, plan, input, files, onExit);
  }
  ensureMcp(name: string) {
    return this.companions.ensure(name);
  }
  select(current: string | undefined, access?: ModelAccess) {
    return this.request({ type: "select", current, access });
  }
  private async request(command: object) {
    const child = this.child;
    if (!child?.stdin.writable) throw Error("Model service unavailable. Restart pi.");
    const id = ++this.next;
    const reply = await new Promise<Reply | undefined>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(undefined);
      }, 30000);
      this.pending.set(id, (r) => {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(r);
      });
      child.stdin.write(JSON.stringify({ ...command, id }) + "\n");
    });
    if (!reply || reply.error || !Array.isArray(reply.models)) throw Error(reply?.error ?? "The isolated model service stopped. Check Podman and restart pi.");
    this.catalog = reply.models;
    this.primary = reply.primary;
  }
  async close() {
    await this.companions.close();
    const child = this.child;
    if (!child) return this.stopped;
    this.child = undefined;
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 3500);
    timer.unref();
    await this.stopped;
    clearTimeout(timer);
  }
}

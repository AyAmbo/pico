import { isTcpPort } from "@shared/ports";
import type { ContainerState, ContainerUsage, NetworkBackend, PublishedPort } from "@shared/types";
import { logger } from "../core/log";
import { run, which, type RunResult } from "../core/proc";

const log = logger("podman");

export interface PodmanInfo {
  available: boolean;
  version?: string;
  rootless?: boolean;
  error?: string;
}

export interface PodmanContainer {
  id: string;
  name: string;
  state: ContainerState;
  image: string;
  labels: Record<string, string>;
  createdAt: number;
  startedAt: number;
  publishedPorts: PublishedPort[];
}

export interface PodmanState {
  state: ContainerState;
  stoppedAt?: number;
  hash?: string;
  image?: string;
  owner?: string;
  id?: string;
  networkFor?: string;
  networkMode?: string;
  limits?: [period: number, quota: number, memory: number, pids: number];
}

function containerState(state: string): ContainerState {
  switch (state) {
    case "running":
    case "paused":
    case "exited":
      return state;
    case "stopped":
      return "exited";
    case "created":
    case "configured":
    case "initialized":
      return "created";
    default:
      return "unknown";
  }
}

export class Podman {
  private bin: string | null = null;
  private infoCache: PodmanInfo | null = null;
  private pendingInfo?: Promise<PodmanInfo>;

  async locate(): Promise<string | null> {
    if (this.bin) return this.bin;
    this.bin = process.env.PICO_PODMAN || (await which("podman"));
    return this.bin;
  }

  async exec(args: string[], opts: { timeoutMs?: number; onLog?: (s: string) => void; input?: string } = {}): Promise<RunResult> {
    const bin = await this.locate();
    if (!bin) return { code: 127, stdout: "", stderr: "podman not found", timedOut: false };
    return run(bin, args, { timeoutMs: opts.timeoutMs ?? 60_000, onStdout: opts.onLog, onStderr: opts.onLog, input: opts.input });
  }

  async info(force = false): Promise<PodmanInfo> {
    if (this.infoCache && !force) return this.infoCache;
    return (this.pendingInfo ??= this.readInfo().finally(() => {
      this.pendingInfo = undefined;
    }));
  }

  private async readInfo(): Promise<PodmanInfo> {
    const bin = await this.locate();
    if (!bin) {
      this.infoCache = { available: false, error: "podman is not installed (or not on PATH)" };
      return this.infoCache;
    }
    const r = await this.exec(["info", "--format", "json"], { timeoutMs: 20_000 });
    if (r.code !== 0) {
      this.infoCache = { available: false, error: r.stderr.trim().split("\n").slice(-2).join(" ") || "podman info failed" };
      return this.infoCache;
    }
    try {
      const j = JSON.parse(r.stdout) as { version?: { Version?: string }; host?: { security?: { rootless?: boolean } } };
      this.infoCache = { available: true, version: j.version?.Version, rootless: !!j.host?.security?.rootless };
    } catch (err) {
      log.warn("cannot parse podman info", err);
      this.infoCache = { available: true };
    }
    return this.infoCache;
  }

  /** The network backend to use for new containers. */
  async networkBackend(setting: NetworkBackend): Promise<Exclude<NetworkBackend, "auto">> {
    if (setting !== "auto") return setting;
    const info = await this.info();
    // Rootless podman defaults to pasta. Rootful bridge networking is frequently broken by
    // Docker's FORWARD DROP policy on hosts that run both, so rootful uses slirp4netns.
    return info.rootless ? "pasta" : "slirp4netns";
  }

  async imageExists(tag: string): Promise<boolean> {
    const r = await this.exec(["image", "exists", tag], { timeoutMs: 15_000 });
    return r.code === 0;
  }

  async state(name: string, detail?: "stoppedAt" | "limits"): Promise<PodmanState> {
    const fmt =
      '{{.State.Status}}|{{index .Config.Labels "pico.hash"}}|{{.ImageName}}|{{index .Config.Labels "pico.root"}}|{{.Id}}|{{index .Config.Labels "pico.network-for"}}|{{.HostConfig.NetworkMode}}' +
      (detail === "limits"
        ? "|{{.HostConfig.CpuPeriod}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}} {{.HostConfig.PidsLimit}}"
        : detail === "stoppedAt"
          ? "|{{.State.FinishedAt.Unix}}|{{.Created.Unix}}|{{.State.StartedAt.Unix}}"
          : "");
    const r = await this.exec(["inspect", "--type", "container", "--format", fmt, name], {
      timeoutMs: 15_000,
    });
    if (r.code !== 0) {
      // Only "no such container" means missing; anything else is an error we must not ignore.
      if (/no such (container|object)|does not exist/i.test(r.stderr)) return { state: "missing" };
      throw new Error(`podman inspect failed: ${r.stderr.trim().slice(-300)}`);
    }
    const [status = "", hash = "", image = "", owner = "", id = "", networkFor, networkMode, finished, created, started] = r.stdout.trim().split("|");
    const state = containerState(status);
    if (detail === "limits") {
      const values = finished?.trim().split(/\s+/).map(Number);
      if (values?.length !== 4 || !values.every(Number.isFinite)) throw new Error("Cannot verify current resource limits.");
      return { state, hash, image, owner, id, networkFor, networkMode, limits: values as PodmanState["limits"] };
    }
    const stoppedAt = state === "exited" ? Number(finished) : state === "created" && Number(started) <= 0 ? Number(created) : NaN;
    return { state, hash, image, owner, id, networkFor, networkMode, stoppedAt: stoppedAt > 0 ? stoppedAt * 1000 : undefined };
  }

  /** Podman would share these files writable with a container joining the helper's network.
   * Bind them read-only instead. The firewall uses their contents on every fresh boot. */
  async networkFiles(id: string, dnsDisabled: boolean, resolverPath?: string): Promise<string[]> {
    const fmt = "{{json .HostsPath}}\n{{json .ResolvConfPath}}";
    const r = await this.exec(["inspect", "--type", "container", "--format", fmt, id], { timeoutMs: 15_000 });
    if (r.code !== 0) throw new Error(`Cannot inspect the network helper. ${r.stderr.trim()}`);
    const [hosts, resolver] = r.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string);
    const dns = dnsDisabled ? "/dev/null" : (resolverPath ?? resolver);
    if (!hosts?.startsWith("/") || !dns?.startsWith("/") || hosts.includes(":") || dns.includes(":")) {
      throw new Error("Cannot safely mount the network helper's hosts and DNS files.");
    }
    return ["-v", `${hosts}:/etc/hosts:ro`, "-v", `${dns}:/etc/resolv.conf:ro`];
  }

  async inspectMounts(name: string): Promise<{ source: string; destination: string; mode: string }[]> {
    const r = await this.exec(["inspect", "--type", "container", "--format", "{{json .Mounts}}", name], { timeoutMs: 15_000 });
    if (r.code !== 0) return [];
    try {
      const arr = JSON.parse(r.stdout) as { Source: string; Destination: string; RW: boolean }[];
      return arr.map((m) => ({ source: m.Source, destination: m.Destination, mode: m.RW ? "rw" : "ro" }));
    } catch {
      return [];
    }
  }

  async stats(name: string): Promise<ContainerUsage | undefined> {
    return (await this.statsFor([name])).values().next().value;
  }

  async statsFor(targets: string[]): Promise<Map<string, ContainerUsage>> {
    if (!targets.length) return new Map();
    const r = await this.exec(["stats", "--no-stream", "--no-trunc", "--format", "json", ...targets], { timeoutMs: 15_000 });
    if (r.code !== 0) return new Map();
    try {
      const rows = JSON.parse(r.stdout) as Record<string, unknown>[];
      const num = (v: unknown) => {
        const n = Number.parseFloat(String(v));
        return Number.isFinite(n) ? n : null;
      };
      return new Map(
        rows.flatMap((s) => {
          const id = s.id ?? s.ID;
          if (typeof id !== "string") return [];
          const str = (v: unknown) => (typeof v === "string" && !v.startsWith("--") ? v : "");
          return [
            [
              id,
              {
                cpuPercent: num(s.cpu_percent ?? s.CPU),
                memUsage: str(s.mem_usage ?? s.MemUsage),
                memPercent: num(s.mem_percent ?? s.MemPerc),
                pids: num(s.pids ?? s.PIDs),
                blockIo: str(s.block_io ?? s.blocki ?? s.BlockIO),
              },
            ],
          ];
        }),
      );
    } catch {
      return new Map();
    }
  }

  async waitReady(name: string, timeoutMs = 20_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      // Ready only when the marker belongs to the current container start (see pico-init).
      const r = await this.exec(["exec", name, "sh", "-c", '[ -f /tmp/pico-ready ] && [ "$(cat /tmp/pico-ready)" = "$(awk \'{print $22}\' /proc/1/stat)" ]'], {
        timeoutMs: 5000,
      });
      if (r.code === 0) return true;
      const st = await this.state(name).catch(() => ({ state: "unknown" as const }));
      if (st.state !== "running") return false;
      await new Promise((res) => setTimeout(res, 250));
    }
    return false;
  }

  async logs(name: string, tail = 50): Promise<string> {
    const r = await this.exec(["logs", "--tail", String(tail), name], { timeoutMs: 10_000 });
    return `${r.stdout}${r.stderr}`;
  }

  /** Containers carrying all of the given labels (Podman ANDs label filters). */
  async listContainers(labels: string | string[]): Promise<PodmanContainer[]> {
    const filters = (Array.isArray(labels) ? labels : [labels]).flatMap((l) => ["--filter", `label=${l}`]);
    const r = await this.exec(["ps", "-a", "--no-trunc", ...filters, "--format", "json"], { timeoutMs: 15_000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Could not list Podman containers.");
    const rows = JSON.parse(r.stdout) as {
      Id: string;
      Names?: string[];
      State: string;
      Labels?: Record<string, string>;
      Image?: string;
      Created?: number;
      StartedAt?: number;
      Ports?: { host_ip?: string; host_port: number; container_port: number; protocol?: string; range?: number }[] | null;
    }[];
    if (!Array.isArray(rows) || rows.some((row) => !row?.Names?.[0] || !row.Id || !row.Labels))
      throw new Error("Podman returned an incomplete container list.");
    return rows.map((row) => ({
      id: row.Id,
      name: row.Names![0]!,
      state: containerState(row.State),
      image: row.Image ?? "",
      labels: row.Labels ?? {},
      createdAt: (row.Created ?? 0) * 1000,
      startedAt: (row.StartedAt ?? 0) * 1000,
      publishedPorts: (row.Ports ?? [])
        .filter((p) => isTcpPort(p.host_port) && isTcpPort(p.container_port))
        .map((p) => ({
          host: p.host_ip || "0.0.0.0",
          hostPort: p.host_port,
          containerPort: p.container_port,
          protocol: p.protocol ?? "tcp",
          count: p.range || 1,
        })),
    }));
  }
}

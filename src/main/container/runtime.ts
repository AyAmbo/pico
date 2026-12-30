import { writeText } from "../core/json-store";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DnsMonitor, probeDns } from "./dns";
import type { ConnectionReport, DnsStatus } from "@shared/wireguard";
import type { PortForward } from "@shared/types";
import { PortForwards } from "./port-forwards";
import { logger } from "../core/log";
import { networkName, type LaunchPlan } from "../sessions/launch";
import type { Podman, PodmanState } from "./podman";

const log = logger("container");
type Owned = PodmanState & { id: string };

export class ContainerRuntime {
  private monitors = new Map<string, DnsMonitor>();
  private forwards = new Map<string, PortForwards>();

  /** @param ownerTag `pico.root` label of the containers this installation created */
  constructor(
    private readonly podman: Podman,
    private readonly ownerTag: string,
    private readonly resources = resolve("resources"),
    private readonly onDnsChange?: (name: string, status: DnsStatus) => void,
    private readonly confirmReplacement?: (name: string, reason: string) => Promise<boolean>,
  ) {}

  dnsStatus(name: string) {
    return this.monitors.get(name)?.status;
  }

  private closeDns(name: string) {
    this.monitors.get(name)?.close();
    this.monitors.delete(name);
  }

  dispose() {
    for (const name of this.monitors.keys()) this.closeDns(name);
  }

  async testWireGuard(plan: LaunchPlan): Promise<ConnectionReport> {
    const { network, containerName: name, configHash } = plan;
    if (!network?.wireGuard) throw Error("Start a WireGuard session to test its connection.");
    const session = await this.owned(name);
    const helper = await this.owned(network.name, { networkFor: name });
    if (
      session?.state !== "running" ||
      helper?.state !== "running" ||
      helper.hash !== configHash ||
      session.hash !== configHash ||
      session.networkMode !== `container:${helper.id}`
    ) {
      throw Error("Wait for this WireGuard session to finish starting before testing.");
    }
    const monitor = this.monitors.get(name);
    await monitor?.refresh();
    const status = monitor?.status ?? { source: "primary" as const, active: network.wireGuard.dns };
    const [report, lookup] = await Promise.all([
      probeDns(this.podman, this.resources, helper.id, network.wireGuard, true),
      // Also check libc in the worker, where the agent actually resolves names.
      this.podman.exec(["exec", "--user", "65534:65534", session.id, "/usr/bin/timeout", "7", "/usr/bin/getent", "ahostsv4", "example.com."], {
        timeoutMs: 9000,
      }),
    ]);
    if (
      (await this.owned(name, { expectedId: session.id }))?.state !== "running" ||
      (monitor && (this.monitors.get(name) !== monitor || monitor.status !== status))
    ) {
      throw Error("The connection changed during the test. Try again.");
    }
    const { handshakes, ...checks } = report;
    const peers = network.wireGuard.tunnels?.map(({ name, networks }, i) => ({ name, networks, handshakeAge: handshakes?.["pico-wg" + (i || "")] ?? null }));
    return { ...checks, peers, checkedAt: Date.now(), active: status.active, source: status.source, lookup: lookup.code === 0 && !!lookup.stdout.trim() };
  }

  /** Inspect by name, then act on the checked ID. A helper must belong to this particular session. */
  private async owned(name: string, opts: { expectedId?: string; networkFor?: string; forLaunch?: boolean } = {}): Promise<Owned | null> {
    const st = await this.podman.state(name);
    if (opts.expectedId && (st.id !== opts.expectedId || st.owner !== this.ownerTag))
      throw new Error("This container has changed. Refresh the list and try again.");
    if (st.state === "missing") return null;
    if (st.owner !== this.ownerTag || (opts.networkFor && st.networkFor !== opts.networkFor)) {
      if (opts.forLaunch) throw new Error(`Container ${name} does not belong to this pico session. Check its ownership in Podman.`);
      return null;
    }
    if (!st.id) throw new Error(`Podman did not return an ID for ${name}.`);
    return { ...st, id: st.id };
  }

  async checkOwned(name: string, id: string) {
    const current = await this.podman.state(name);
    if (current.owner !== this.ownerTag || current.id !== id) {
      throw new Error("This container has changed. Refresh the list and try again.");
    }
    return current.state;
  }

  async syncPorts(name: string, ports: PortForward[], strictPort?: number): Promise<void> {
    if (!ports.length) {
      this.closePorts(name);
      return;
    }
    const st = await this.podman.state(name);
    if (st.owner !== this.ownerTag || !st.id || (st.state !== "running" && st.state !== "paused")) {
      this.closePorts(name);
      return;
    }
    const bin = await this.podman.locate();
    if (!bin) throw new Error("Podman is unavailable.");
    const group = this.forwards.get(name) ?? new PortForwards();
    this.forwards.set(name, group);
    await group.sync(bin, st.id, ports, strictPort);
  }

  portStatuses(name: string, ports: PortForward[]) {
    return this.forwards.get(name)?.statuses(ports) ?? ports.map((port) => ({ ...port, boundPort: null }));
  }

  private closePorts(name: string): void {
    this.forwards.get(name)?.clear();
    this.forwards.delete(name);
  }

  private async start(st: Owned | null, args: string[], onLog?: (s: string) => void): Promise<string> {
    if (st?.state === "running") return st.id;
    const command = st ? [st.state === "paused" ? "unpause" : "start", st.id] : args;
    const r = await this.podman.exec(command, { timeoutMs: 120_000, onLog });
    if (r.code !== 0) throw new Error(`Cannot start container: ${r.stderr.trim().split("\n").slice(-3).join(" ")}`);
    if (st) return st.id;
    const id = r.stdout.trim().split("\n").at(-1);
    if (!id || !/^[0-9a-f]{64}$/.test(id)) throw new Error("Podman did not return a container ID.");
    return id;
  }

  private async ready(id: string): Promise<void> {
    if (await this.podman.waitReady(id)) return;
    const logs = await this.podman.logs(id, 20);
    throw new Error(`Container did not become ready.\n${logs.trim()}`);
  }

  /** Bring up the firewall first, including on restart. Only the read-only helper receives VPN keys. */
  private async prepareNetwork(
    network: NonNullable<LaunchPlan["network"]>,
    helper: Owned | null,
    session: Owned | null,
    onLog?: (s: string) => void,
  ): Promise<string> {
    const vpn = network.wireGuard;
    if (helper?.state === "running" && (await this.podman.waitReady(helper.id, 1000))) {
      // The base interface can be ready before the optional route setup finishes.
      if (!vpn?.tunnels || (await this.podman.exec(["exec", helper.id, "cmp", "-s", "/run/pico-vpn-init", "/run/pico-vpn-routes"])).code === 0)
        return helper.id;
    }

    // A stopped or partially initialized helper needs a fresh network namespace. A running
    // session would still be attached to the old one, so restart it after setup completes.
    if (session) await this.stopOne(session);
    if (helper) await this.stopOne(helper);
    const id = await this.start(helper, network.runArgs, onLog);
    if (vpn) {
      const command = vpn.tunnels
        ? ["/usr/bin/python3", "-I", "-S", "-c", readFileSync(resolve(this.resources, "helper", "wireguard-routes.py"), "utf8")]
        : ["/usr/local/bin/pico-wireguard", ...vpn.args];
      const r = await this.podman.exec(["exec", "-i", "--user", "0", id, ...command], {
        input: vpn.tunnels ? JSON.stringify(vpn.tunnels) : vpn.config,
        timeoutMs: 20_000 + (vpn.tunnels?.length ?? 0) * 2000,
      });
      if (r.code !== 0) throw new Error(`Could not start WireGuard. Check the configuration and Podman support for kernel WireGuard. ${r.stderr.trim()}`);
    }
    await this.ready(id);
    return id;
  }

  /** Podman can update positive resource limits even on a stopped worker.
   * Removing a limit needs a new worker on Podman versions that ignore zero. */
  private async resourceChanges(id: string, limits: NonNullable<LaunchPlan["limits"]>): Promise<string[] | null> {
    const fmt = "{{.HostConfig.CpuPeriod}} {{.HostConfig.CpuQuota}} {{.HostConfig.Memory}} {{.HostConfig.PidsLimit}}";
    const r = await this.podman.exec(["inspect", "--type", "container", "--format", fmt, id]);
    const values = r.stdout.trim().split(/\s+/).map(Number);
    if (r.code !== 0 || values.length !== 4 || values.some((v) => !Number.isFinite(v))) throw new Error("Cannot verify current resource limits.");
    const [period, quota, memory, pids] = values as [number, number, number, number];
    const args: string[] = [];
    if ((limits.cpus === null && quota > 0) || (limits.memoryMb === null && memory > 0)) return null;
    if (limits.cpus && (period <= 0 || Math.abs(quota / period - limits.cpus) > 0.00001)) args.push("--cpus", String(limits.cpus));
    if (limits.memoryMb && memory !== Math.round(limits.memoryMb) * 1048576) args.push("--memory", Math.round(limits.memoryMb) + "m");
    if ((limits.pidsLimit ?? -1) !== (pids > 0 ? pids : -1)) args.push("--pids-limit", String(limits.pidsLimit ?? -1));
    return args;
  }

  /** A restricted session never starts on a fallback network, even when setup fails. */
  async ensure(plan: LaunchPlan, onLog?: (s: string) => void, current = () => true): Promise<void> {
    const check = () => {
      if (!current()) throw Error("Session start cancelled.");
    };
    const { containerName: name, network, configHash } = plan;
    let session = await this.owned(name, { forLaunch: true });
    if (session?.networkFor) throw new Error("A network helper cannot be used as a session.");
    const changes = session && session.hash === configHash && plan.limits ? await this.resourceChanges(session.id, plan.limits) : [];
    let incompleteRules = false;
    // Older builds could create a helper even when an allowlisted address was missing.
    // Compare names only, so regular DNS rotation keeps the existing worker.
    if (session && network && session.hash === configHash && network.runArgs.some((arg) => arg.startsWith("PICO_ALLOW_HOSTS="))) {
      const hosts = network.runArgs.flatMap((arg, i) => (network.runArgs[i - 1] === "--add-host" ? [arg.split(":")[0]] : []));
      if (hosts.length) {
        const helper = await this.owned(network.name, { networkFor: name, forLaunch: true });
        if (helper) {
          const result = await this.podman.exec(["inspect", "--type", "container", "--format", "{{json .HostConfig.ExtraHosts}}", helper.id]);
          if (result.code !== 0) throw Error("Cannot verify the network helper's hostname mappings.");
          const existing: string[] = JSON.parse(result.stdout) ?? [];
          incompleteRules = hosts.some((h) => !existing.some((entry) => entry.startsWith(h + ":")));
        }
      }
    }
    check();
    if (session && changes?.length && !incompleteRules) {
      const updated = await this.podman.exec(["update", ...changes, session.id]);
      if (updated.code !== 0) throw new Error("Could not apply resource limits. The existing container was kept. " + updated.stderr.trim().slice(-300));
    }
    if (session && (session.hash !== configHash || changes === null || incompleteRules)) {
      const reason = incompleteRules
        ? "The previous network helper is missing DNS mappings."
        : changes === null
          ? "Podman needs a new container to clear this limit."
          : session.image && session.image !== plan.runArgs.at(-1) && plan.legacyModels
            ? "This session uses an older system image."
            : undefined;
      if (reason && !(await this.confirmReplacement?.(name, reason)))
        throw Error("Container kept. Copy any files you need before retrying with the new configuration.");
      check();
      log.info(`recreating ${name} (${changes === null ? "limit removed" : "config changed"})`);
      await this.finish(name, session.id, true, check);
      session = null;
    }
    check();
    // A stopped container's inspect data reflects old limits until it starts again.
    const verifyLimits = async (id: string) => {
      if (changes?.length && plan.limits && (await this.resourceChanges(id, plan.limits))?.length !== 0) {
        await this.stop(name, id);
        throw new Error("Podman did not apply the requested resource limits. The container was stopped.");
      }
    };
    if (!network) {
      this.closeDns(name);
      const id = await this.start(session, plan.runArgs, onLog);
      try {
        check();
        await verifyLimits(id);
        await this.ready(id);
        check();
      } catch (error) {
        if (!session || session.state === "exited" || session.state === "created")
          await this.stop(name, id).catch((err) => log.warn("Could not stop incomplete launch", err));
        throw error;
      }
      return;
    }

    let helper = await this.owned(network.name, { networkFor: name, forLaunch: true });
    check();
    if (session && (!helper || helper.hash !== configHash || session.networkMode !== `container:${helper.id}`)) {
      await this.stop(name, session.id);
      throw new Error("The session is no longer linked to its network helper. Delete the container in Containers to recreate it.");
    }
    if (helper && helper.hash !== configHash) {
      await this.removeOne(helper);
      helper = null;
    }

    try {
      // The resolver bind mount must refer to the current monitor’s file. A worker
      // left running across an app exit needs a fresh bind before monitoring resumes.
      if (network.resolverPath && session && (session.state === "running" || session.state === "paused") && !this.monitors.has(name)) {
        await this.stopOne(session);
        session.state = "exited";
      }
      check();
      const id = await this.prepareNetwork(network, helper, session, onLog);
      check();
      if (network.resolverPath && network.wireGuard) {
        const { dns, fallback } = network.wireGuard;
        const current = this.monitors.get(name);
        if (!current || current.helper !== id || !session || session.state === "exited" || helper?.state !== "running") {
          this.closeDns(name);
          const monitor = new DnsMonitor(
            network.resolverPath,
            id,
            dns,
            () => probeDns(this.podman, this.resources, id, { dns, fallback }, false),
            (status) => this.onDnsChange?.(name, status),
          );
          this.monitors.set(name, monitor);
          await monitor.refresh();
        }
      } else this.closeDns(name);
      const args = [...plan.runArgs];
      if (!session) {
        const mode = args.indexOf("--network");
        if (mode < 0 || args[mode + 1] !== `container:${network.name}`) throw new Error("Missing session network binding.");
        args[mode + 1] = `container:${id}`;
        const files = await this.podman.networkFiles(id, network.dnsDisabled, network.resolverPath);
        if (network.workerHosts) {
          const { hide, path } = network.workerHosts;
          const hosts = await this.podman.exec(["exec", id, "cat", "/etc/hosts"]);
          const index = files.findIndex((v) => v.endsWith(":/etc/hosts:ro"));
          if (hosts.code !== 0 || index < 0) throw Error("Could not prepare session host mappings.");
          const visible = hosts.stdout.split("\n").filter((line) => !line.split(/\s+/).some((h) => hide.includes(h.toLowerCase())));
          writeText(path, visible.join("\n"), 0o644);
          files[index] = path + ":/etc/hosts:ro";
        }
        args.splice(args.length - 1, 0, ...files);
      }
      check();
      const workerId = await this.start(session, args, onLog);
      await verifyLimits(workerId);
      const worker = await this.owned(name, { expectedId: workerId });
      if (worker?.state !== "running" || worker.networkMode !== `container:${id}` || !(await this.podman.waitReady(id, 1000))) {
        throw new Error("Could not verify the session's protected network.");
      }
      check();
    } catch (err) {
      this.closeDns(name);
      // Preserve the writable layer of existing sessions. Clean up incomplete first launches.
      const cleanup = session ? this.stop(name, session.id) : this.remove(name);
      await cleanup.catch((error) => log.warn(`could not clean up ${name}`, error));
      throw err;
    }
  }

  private async stopOne(st: Owned): Promise<void> {
    if (st.state === "exited" || st.state === "created") return;
    // Podman refuses to stop paused containers, including ones paused outside pico.
    if (st.state === "paused") await this.podman.exec(["unpause", st.id], { timeoutMs: 15_000 });
    const r = await this.podman.exec(["stop", "-t", "5", st.id], { timeoutMs: 30_000 });
    if (r.code !== 0) {
      const after = await this.podman.state(st.id);
      if (after.state !== "exited" && after.state !== "missing") throw new Error(`Could not stop container: ${r.stderr.trim().slice(-300)}`);
    }
    st.state = "exited";
  }

  private async removeOne(st: Owned): Promise<void> {
    const r = await this.podman.exec(["rm", "-f", "-t", "3", st.id], { timeoutMs: 60_000 });
    if (r.code !== 0 && (await this.podman.state(st.id)).state !== "missing") {
      throw new Error(`Could not delete container. ${r.stderr.trim().slice(-300)}`);
    }
  }

  /** Podman requires removal of the dependent session before its network helper. */
  private async finish(name: string, expectedId: string | undefined, remove: boolean, beforeChange?: () => void): Promise<void> {
    const session = await this.owned(name, { expectedId });
    beforeChange?.();
    this.closePorts(name);
    this.closeDns(name);
    const finishOne = (st: Owned) => (remove ? this.removeOne(st) : this.stopOne(st));
    if (session) await finishOne(session);
    if (session?.networkFor) return;
    const helper = await this.owned(networkName(name), { networkFor: name });
    if (helper) await finishOne(helper);
  }

  async stop(name: string, expectedId?: string): Promise<void> {
    await this.finish(name, expectedId, false);
  }

  async remove(name: string, expectedId?: string): Promise<void> {
    await this.finish(name, expectedId, true);
  }

  /** Automatic cleanup never stops a process. Recheck both IDs and ages, then let
   * Podman refuse a concurrent start by removing without --force. */
  async removeStopped(name: string, id: string, helperId: string | undefined, cutoff: number, eligible: () => boolean): Promise<boolean> {
    const [worker, helper] = await Promise.all([this.podman.state(name, true), this.podman.state(networkName(name), true)]);
    const old = (st: PodmanState, expected: string) =>
      st.owner === this.ownerTag &&
      st.id === expected &&
      (st.state === "exited" || st.state === "created") &&
      st.stoppedAt !== undefined &&
      st.stoppedAt > 0 &&
      st.stoppedAt <= cutoff;
    if (!old(worker, id) || worker.networkFor) return false;
    if (helperId ? !old(helper, helperId) || helper.networkFor !== name : helper.state !== "missing") return false;
    if (!eligible()) return false;
    for (const target of helperId ? [id, helperId] : [id]) {
      const result = await this.podman.exec(["rm", target]);
      if (result.code !== 0) throw new Error("Podman refused automatic removal. " + result.stderr.trim().slice(-300));
    }
    this.closePorts(name);
    this.closeDns(name);
    return true;
  }

  pause(name: string): Promise<boolean> {
    return this.changePause(name, "pause");
  }

  unpause(name: string): Promise<boolean> {
    return this.changePause(name, "unpause");
  }

  private async changePause(name: string, command: "pause" | "unpause"): Promise<boolean> {
    const session = await this.owned(name);
    if (!session || session.networkFor) return false;
    const result = await this.podman.exec([command, session.id]);
    const action = command === "pause" ? "pause" : "resume";
    if (result.timedOut) throw Error("Podman timed out trying to " + action + " the container. Check its state in Containers.");
    if (result.code === 0) return true;

    // crun prints the cause before Podman's generic "exit status 1" line.
    const status = result.code === null ? "" : ` (Podman exit ${result.code})`;
    const failure = `Could not ${action} the container${status}.`;
    if (/without a cgroup|no cgroup (?:path|configured)/i.test(result.stderr)) {
      const state = command === "pause" ? "The agent may still be running." : "The agent may still be paused.";
      throw Error(`${failure} This container has no cgroup. ${state} Check Containers before reopening pico from your desktop login.`);
    }
    const detail = result.stderr
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.includes("level=warning"))
      .slice(-2)
      .join(" ")
      .replace(/\b[a-f0-9]{64}\b/gi, "[container]")
      .replace(/\x1b\[[0-9;]*m|[\x00-\x1f\x7f]/g, "")
      .slice(-350);
    throw Error(failure + " " + (detail || "Check the session in Containers."));
  }

  /** Kill stray pi processes left in the container (after a forced driver stop). */
  async killPi(name: string): Promise<void> {
    const session = await this.owned(name);
    if (!session) return;
    // Bracketed first character prevents pkill matching this cleanup shell.
    const pattern = "([/]pico/bridge/session[.]mjs|[d]ist/bundle/cli[.]js)";
    await this.podman.exec(["exec", session.id, "sh", "-c", `pkill -TERM -f '${pattern}'; sleep 1; pkill -KILL -f '${pattern}' || true`], {
      timeoutMs: 15_000,
    });
  }

  async piRunning(name: string): Promise<boolean> {
    const r = await this.podman.exec(["exec", name, "pgrep", "-f", "(/pico/bridge/session[.]mjs|dist/bundle/cli[.]js)"], { timeoutMs: 10_000 });
    return r.code === 0 && r.stdout.trim().length > 0;
  }
}

import { randomUUID } from "node:crypto";
import { closeSync, fchmodSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { ConnectionReport, DnsStatus, ResolverCheck } from "@shared/wireguard";
import type { Podman } from "./podman";
import type { WireGuardLaunch } from "./wireguard";

type Servers = Pick<WireGuardLaunch, "dns" | "fallback">;
type Probe = Pick<ConnectionReport, "resolvers" | "handshakeAge" | "internet"> & { handshakes?: Record<string, number | null> };

/** Only the trusted, read-only helper runs the probe. Pass IPs, never the WireGuard configuration. */
export async function probeDns(podman: Podman, resources: string, helper: string, servers: Servers, full: boolean): Promise<Probe> {
  const args = JSON.stringify({ primary: servers.dns, fallback: servers.fallback ?? [], full });
  const result = await podman.exec(["exec", "-i", "--user", "0", helper, "/usr/bin/python3", "-I", "-S", "-", args], {
    input: readFileSync(join(resources, "helper", "wireguard-dns.py"), "utf8"),
    timeoutMs: 12000,
  });
  if (result.code !== 0) throw Error("The WireGuard network helper could not complete its checks. Make sure the session is running.");
  return JSON.parse(result.stdout) as Probe;
}

export function selectResolvers(rows: ResolverCheck[], current: DnsStatus): DnsStatus {
  // A filtered/negative response must not trigger forwarding to a public backup.
  for (const backup of [false, true]) {
    const candidates = rows.filter((r) => r.backup === backup && r.routed);
    const working = candidates.filter((r) => typeof r.udp === "number");
    const usable = working.length ? working : candidates.filter((r) => r.udp === "no answer");
    if (usable.length) {
      return {
        source: backup ? "fallback" : "primary",
        active: usable.slice(0, 3).map((r) => r.address),
        warning: !working.length ? "DNS replied without an address. Check the resolver’s filtering policy." : undefined,
      };
    }
  }
  return { ...current, warning: "No DNS server responded. Test the connection to check the tunnel." };
}

// A single, fixed-size write preserves the inode of the read-only bind mount.
// Create it afresh before each worker start. Never reopen a profile-supplied path for writing.
function publish(fd: number, servers: string[]) {
  const content =
    servers
      .map((ip) => "nameserver " + ip + "\n")
      .join("")
      .padEnd(255, " ") + "\n";
  if (writeSync(fd, content, 0, "utf8") !== content.length) throw Error("Could not save WireGuard DNS servers.");
}

export class DnsMonitor {
  private fd: number | null;
  private timer?: NodeJS.Timeout;
  private pending?: Promise<void>;
  status: DnsStatus;

  constructor(
    file: string,
    readonly helper: string,
    primary: string[],
    private readonly check: () => Promise<Probe>,
    private readonly changed: (status: DnsStatus) => void,
  ) {
    this.status = { active: primary.slice(0, 3), source: "primary" };
    const tmp = file + "." + randomUUID();
    this.fd = openSync(tmp, "wx", 0o644);
    try {
      fchmodSync(this.fd, 0o644);
      publish(this.fd, this.status.active);
      renameSync(tmp, file);
    } catch (error) {
      this.close();
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  refresh() {
    return (this.pending ??= this.update().finally(() => {
      this.pending = undefined;
      if (this.fd !== null) this.timer = setTimeout(() => void this.refresh(), 30000).unref();
    }));
  }

  private async update() {
    clearTimeout(this.timer);
    if (this.fd === null) return;
    let next;
    try {
      const probe = await this.check();
      if (this.fd === null) return;
      next = selectResolvers(probe.resolvers, this.status);
      if (this.status.active.join() !== next.active.join()) publish(this.fd, next.active);
    } catch {
      next = { ...this.status, warning: "Automatic DNS check failed. The last DNS settings are still in use." };
    }
    if (this.fd === null) return;
    const notify = next.source !== this.status.source || next.warning !== this.status.warning;
    this.status = next;
    if (notify) this.changed(next);
  }

  close() {
    clearTimeout(this.timer);
    if (this.fd !== null) closeSync(this.fd);
    this.fd = null;
  }
}

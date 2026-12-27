import type { ContainerTraffic } from "@shared/types";
import type { Podman, PodmanContainer } from "./podman";
import { networkName } from "../sessions/launch";

/** One management target per session. A stranded helper remains visible for cleanup. */
export function managementTargets(rows: PodmanContainer[]): PodmanContainer[] {
  const names = new Set(rows.map((row) => row.name));
  return rows.filter((row) => {
    const session = row.labels["pico.network-for"];
    return !session || row.name !== networkName(session) || !names.has(session);
  });
}

interface NetworkSample {
  received: number;
  sent: number;
  at: number;
  startedAt: number;
}

export function parseNetworkFiles(text: string) {
  let received = 0;
  let sent = 0;
  let haveCounters = false;
  const listening = new Set<number>();
  for (const line of text.split("\n")) {
    const device = /^\s*([^\s:]+):\s+((?:\d+\s+){15}\d+)\s*$/.exec(line);
    if (device && !/^pico-wg\d*$/.test(device[1]!)) {
      // WireGuard's outer interface already counts the same traffic. Keep loopback for previews.
      const fields = device[2]!.split(/\s+/);
      received += Number(fields[0]);
      sent += Number(fields[8]);
      haveCounters = true;
    }
    const tcp = /^\s*\d+:\s+[\da-f]+:([\da-f]{4})\s+[\da-f]+:[\da-f]{4}\s+0a\s/i.exec(line);
    if (tcp) listening.add(Number.parseInt(tcp[1]!, 16));
  }
  return { counters: haveCounters ? { received, sent } : undefined, listeningTcp: [...listening].sort((a, b) => a - b) };
}

export function networkRates(current: NetworkSample, previous: NetworkSample | undefined): ContainerTraffic {
  const elapsed = previous && current.startedAt === previous.startedAt ? (current.at - previous.at) / 1000 : 0;
  return {
    received: current.received,
    sent: current.sent,
    receivedPerSecond: previous && elapsed > 0 && current.received >= previous.received ? (current.received - previous.received) / elapsed : null,
    sentPerSecond: previous && elapsed > 0 && current.sent >= previous.sent ? (current.sent - previous.sent) / elapsed : null,
  };
}

export class ContainerOverview {
  private readings = new Map<string, NetworkSample>();

  constructor(private readonly podman: Podman) {}

  async networks(containers: PodmanContainer[]) {
    const running = containers.filter((entry) => entry.state === "running");
    const runningIds = new Set(running.map((c) => c.id));
    for (const id of this.readings.keys()) if (!runningIds.has(id)) this.readings.delete(id);
    const results = new Map<string, { traffic?: ContainerTraffic; listeningTcp: number[] }>();
    // Keep polling work bounded when an installation has many containers.
    for (let i = 0; i < running.length; i += 6) {
      await Promise.all(
        running.slice(i, i + 6).map(async (container) => {
          const r = await this.podman.exec(
            ["exec", container.id, "/bin/sh", "-c", "/usr/bin/cat /proc/net/dev /proc/net/tcp && { [ ! -r /proc/net/tcp6 ] || /usr/bin/cat /proc/net/tcp6; }"],
            { timeoutMs: 4_000 },
          );
          if (r.code !== 0) return;
          const { counters, listeningTcp } = parseNetworkFiles(r.stdout);
          let traffic: ContainerTraffic | undefined;
          if (counters) {
            const previous = this.readings.get(container.id);
            const sample = { ...counters, startedAt: container.startedAt, at: Date.now() };
            traffic = networkRates(sample, previous);
            this.readings.set(container.id, sample);
          }
          results.set(container.id, { traffic, listeningTcp });
        }),
      );
    }
    return results;
  }
}

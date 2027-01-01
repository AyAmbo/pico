import { createHash } from "node:crypto";
import { closeSync, fstatSync, lstatSync, readSync } from "node:fs";
import { join } from "node:path";
import { recordTime } from "@shared/metrics";
import { summarizeMetrics, type MetricsReport, type SessionSample } from "@shared/metrics-report";
import type { MetricsQuery } from "@shared/ipc";
import type { MetricRecord } from "@shared/types";
import { openNoFollow } from "../core/safe-fs";
import { JsonlDecoder } from "../core/jsonl";
import { sessionPaths } from "./layout";
import { SessionStore } from "./session-store";
import { isMetric } from "./metrics";

type Source = SessionSample & { stamp: string; bytes: number; digest: string };
const cacheBudget = 64 * 1024 * 1024;

// Runs only on the metrics worker. Open first so the stamp and data describe
// the same regular file. A changed log is reread, including any partial line.
function sample(state: string, id: string, title: string, previous?: Source): Source | undefined {
  if (!lstatSync(state, { throwIfNoEntry: false })?.isDirectory()) return;
  const fd = openNoFollow(join(state, "metrics.jsonl"));
  if (fd === null) return;
  try {
    const stat = fstatSync(fd, { bigint: true });
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    const bytes = Number(stat.size);
    const records: MetricRecord[] = [];
    const decoder = new JsonlDecoder(
      (r) => {
        if (isMetric(r)) records.push(r);
      },
      undefined,
      8 * 1024 * 1024,
    );
    const buffer = Buffer.allocUnsafe(Math.min(bytes, 256 * 1024));
    // Two same-size writes can have identical timestamps on portable
    // filesystems. Check the bytes before reusing a parsed log.
    const read = (parse: boolean) => {
      const hash = createHash("sha256");
      for (let offset = 0; offset < bytes;) {
        const size = readSync(fd, buffer, 0, Math.min(buffer.length, bytes - offset), offset);
        if (!size) throw Error("Metrics log truncated");
        const chunk = buffer.subarray(0, size);
        hash.update(chunk);
        if (parse) decoder.push(chunk);
        offset += size;
      }
      return hash.digest("hex");
    };
    if (previous?.stamp === stamp && read(false) === previous.digest) return previous.title === title ? previous : { ...previous, title };
    const digest = read(true);
    return { id, title, records, bytes, stamp, digest };
  } finally {
    closeSync(fd);
  }
}

export class MetricsCache {
  private files = new Map<string, Source>();
  private last?: { since: number; provider: string; report: MetricsReport };
  constructor(private readonly profile: string) {}
  query({ sinceMs = -Infinity, provider = "" }: MetricsQuery) {
    const sources: Source[] = [];
    const next = new Map<string, Source>();
    let budget = cacheBudget;
    let unchanged = !!this.last && provider === this.last.provider;
    for (const { id, title } of new SessionStore(this.profile).list()) {
      const cached = this.files.get(id);
      let source;
      try {
        source = sample(sessionPaths(this.profile, id).state, id, title, cached);
      } catch {
        continue;
      } // A concurrent session removal should not hide other results.
      if (!source) continue;
      sources.push(source);
      if (source !== cached) unchanged = false;
      if (source.bytes <= budget) {
        budget -= source.bytes;
        next.set(id, source);
      }
    }
    unchanged &&= sources.length === this.files.size;
    this.files = next;
    // A rolling time range can lose rows even with no writes to the files.
    const last = this.last;
    if (
      unchanged &&
      last &&
      (last.since === sinceMs || !sources.some((s) => s.records.some((row) => recordTime(row) >= last.since !== recordTime(row) >= sinceMs)))
    )
      return last.report;
    const report = summarizeMetrics(sources, provider, sinceMs);
    this.last = sources.length === next.size ? { since: sinceMs, provider, report } : undefined;
    return report;
  }
}

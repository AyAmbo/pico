import { linearFit, ttftPoint, type LinearFit } from "@shared/metrics";
import type { MetricRecord } from "@shared/types";
import { JsonlDecoder } from "../core/jsonl";
import { readChunksNoFollow } from "../core/safe-fs";
import type { SessionStore } from "./session-store";

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
/** Metric lines are written inside the container: validate their shape. */
export function isMetric(r: unknown): r is MetricRecord {
  if (!r || typeof r !== "object") return false;
  const m = r as Record<string, unknown>;
  if (m.type === "tool") return typeof m.toolName === "string" && num(m.durationMs) && num(m.at);
  if (m.type !== "assistant") return false;
  const u = m.usage as Record<string, unknown> | undefined;
  return (
    num(m.messageTs) &&
    num(m.requestStart) &&
    num(m.endAt) &&
    (m.firstTokenAt === null || num(m.firstTokenAt)) &&
    !!u &&
    typeof u === "object" &&
    num(u.input) &&
    num(u.output)
  );
}

/** The chat needs one estimate per model, never a copy of every session's logs. */
export async function profileFits(store: SessionStore, current: () => boolean): Promise<[string, LinearFit][]> {
  const groups = new Map<string, { x: number; y: number }[]>();
  function add(record: unknown) {
    if (!isMetric(record) || record.type !== "assistant" || typeof record.provider !== "string" || typeof record.model !== "string") return;
    const point = ttftPoint(record);
    if (!point) return;
    const key = record.provider + "/" + record.model;
    const group = groups.get(key);
    if (group) group.push(point);
    else groups.set(key, [point]);
  }

  for await (const file of store.metricFiles()) {
    if (!current()) return [];
    // Like the live metrics reader, only count LF-terminated records up to 8 MiB.
    const decoder = new JsonlDecoder(add, undefined, 8 * 1024 * 1024);
    try {
      await readChunksNoFollow(file, (chunk) => decoder.push(chunk), current);
    } catch {
      // A session can be removed or its metrics replaced during the scan.
    }
  }
  const fits: [string, LinearFit][] = [];
  for (const [key, points] of groups) {
    const fit = linearFit(points);
    if (fit) fits.push([key, fit]);
  }
  return fits;
}

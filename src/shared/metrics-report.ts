import { aggregate, byDay, deriveMetric, linearFit, recordTime, ttftPoints } from "./metrics";
import type { AssistantMetric, MetricRecord } from "./types";

export type SessionSample = { id: string; title: string; records: MetricRecord[] };
export type MetricsReport = ReturnType<typeof summarizeMetrics>;

// Limit the speed plot, never the fit or scatter data. Packed coordinates
// avoid cloning thousands of nested objects across both IPC boundaries.
function modelStats(label: string, records: AssistantMetric[]) {
  const points = ttftPoints(records);
  const coordinates = new Float64Array(points.length * 2);
  points.forEach(({ x, y }, i) => {
    coordinates[2 * i] = x;
    coordinates[2 * i + 1] = y;
  });
  return { label, coordinates, fit: linearFit(points), agg: aggregate(records) };
}
function recent(answers: AssistantMetric[], field: "readTps" | "outputTps") {
  const points = [];
  for (let i = answers.length - 1; i >= 0 && points.length < 120; i--) {
    const r = answers[i]!;
    const y = deriveMetric(r)[field];
    if (y != null) points.push({ y, at: r.endAt, model: r.model });
  }
  return points.reverse();
}

export function summarizeMetrics(samples: SessionSample[], provider = "", since = -Infinity, showSessions = true) {
  const byProvider = new Map<string, AssistantMetric[]>();
  const period = samples.map(({ id, title, records }) => {
    const rows = records.filter((r) => recordTime(r) >= since);
    for (const r of rows) {
      if (r.type !== "assistant" || !r.provider) continue;
      const group = byProvider.get(r.provider);
      if (group) group.push(r);
      else byProvider.set(r.provider, [r]);
    }
    return { id, title, rows };
  });
  const selectedProvider = byProvider.has(provider) ? provider : "";
  const providerStats = new Map([...byProvider].map(([name, group]) => [name, aggregate(group)]));
  const records: MetricRecord[] = [];
  const sessions = [];
  for (const { id, title, rows } of period) {
    const visible = selectedProvider ? rows.filter((r) => r.type === "assistant" && r.provider === selectedProvider) : rows;
    if (!visible.length) continue;
    for (const row of visible) records.push(row);
    if (showSessions) sessions.push({ id, title, agg: aggregate(visible) });
  }
  sessions.sort((a, b) => b.agg.cost - a.agg.cost || b.agg.turns - a.agg.turns);
  const assistants = records.filter((r) => r.type === "assistant").sort((a, b) => a.endAt - b.endAt);
  const byModel = new Map<string, AssistantMetric[]>();
  for (const r of assistants) {
    const key = r.provider + "/" + r.model;
    const group = byModel.get(key);
    if (group) group.push(r);
    else byModel.set(key, [r]);
  }
  const models = [...byModel].sort((a, b) => b[1].length - a[1].length).map(([label, rows]) => modelStats(label, rows));
  const tools = new Map<string, { n: number; err: number; ms: number }>();
  for (const r of records) {
    if (r.type !== "tool") continue;
    const stats = tools.get(r.toolName) ?? { n: 0, err: 0, ms: 0 };
    stats.n++;
    if (r.isError) stats.err++;
    stats.ms += r.durationMs;
    tools.set(r.toolName, stats);
  }
  return {
    count: records.length,
    providerStats,
    selectedProvider,
    agg: providerStats.get(selectedProvider) ?? aggregate(records),
    days: [...byDay(records)].sort(([a], [b]) => a.localeCompare(b)).map(([label, recs]) => ({ label, stats: aggregate(recs) })),
    models,
    speed: { read: recent(assistants, "readTps"), output: recent(assistants, "outputTps") },
    toolStats: [...tools].sort((a, b) => b[1].n - a[1].n),
    sessions: sessions.slice(0, 30),
  };
}

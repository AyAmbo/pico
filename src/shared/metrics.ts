import type { AssistantMetric, DerivedMetric, MetricRecord, ToolMetric } from "./types";

export const CHAT_ESTIMATE_REFRESH_MS = 30_000;

export function deriveMetric(m: AssistantMetric): DerivedMetric {
  const ttftMs = m.firstTokenAt != null ? Math.max(0, m.firstTokenAt - m.requestStart) : null;
  const streamMs = m.firstTokenAt != null ? m.endAt - m.firstTokenAt : null;
  const out = m.usage.output ?? 0;
  const outputTps = streamMs != null && streamMs > 50 && out > 0 ? (out / streamMs) * 1000 : null;
  // Read speed: what the model had to read (cache reads are nearly free) per second until the first
  // token. TTFT also contains network/queue latency, so this is a lower bound of the true prefill speed.
  const readTokens = (m.usage.input ?? 0) + (m.usage.cacheWrite ?? 0);
  const readTps = ttftMs != null && ttftMs >= 20 && readTokens > 0 ? (readTokens / ttftMs) * 1000 : null;
  return {
    ttftMs,
    durationMs: Math.max(0, m.endAt - m.requestStart),
    outputTps,
    readTokens,
    readTps,
    inputTokens: m.usage.input ?? 0,
    outputTokens: out,
    cacheRead: m.usage.cacheRead ?? 0,
    cacheWrite: m.usage.cacheWrite ?? 0,
    cost: m.usage.cost?.total ?? 0,
  };
}

export interface LinearFit {
  intercept: number;
  slope: number;
  n: number;
  r2: number;
}

/** Least-squares fit y = a + b·x. Returns null with fewer than `minSamples` points or no x variance. */
export function linearFit(points: { x: number; y: number }[], minSamples = 5): LinearFit | null {
  const n = points.length;
  if (n < minSamples) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    sxx += (p.x - mx) ** 2;
    sxy += (p.x - mx) * (p.y - my);
    syy += (p.y - my) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  const r2 = syy === 0 ? 1 : (sxy * sxy) / (sxx * syy);
  return { intercept, slope, n, r2 };
}

export function ttftPoint(r: AssistantMetric) {
  if (r.firstTokenAt == null) return null;
  const y = r.firstTokenAt - r.requestStart;
  return y >= 0 && y < 600_000 ? { x: (r.usage.input ?? 0) + (r.usage.cacheWrite ?? 0), y } : null;
}

export function ttftPoints(records: MetricRecord[], provider?: string, model?: string): { x: number; y: number }[] {
  const points = [];
  for (const r of records) {
    if (r.type !== "assistant" || (provider != null && r.provider !== provider) || (model != null && r.model !== model)) continue;
    const point = ttftPoint(r);
    if (point) points.push(point);
  }
  return points;
}

/** TTFT model per provider/model, based on uncached input tokens. */
export function ttftModel(records: MetricRecord[], provider: string, model: string): LinearFit | null {
  return linearFit(ttftPoints(records, provider, model));
}

/**
 * Read speed from a TTFT-vs-input fit: each additional input token costs `slope` ms, so the model
 * reads 1000/slope tokens per second (fixed latency — the intercept — is excluded).
 */
export function fitReadTps(fit: LinearFit | null): number | null {
  return fit && fit.slope > 0 ? 1000 / fit.slope : null;
}

export function estimateTtft(fit: LinearFit | null, inputTokens: number): number | null {
  if (!fit) return null;
  return Math.max(0, fit.intercept + fit.slope * inputTokens);
}

const costKinds = ["input", "cacheRead", "cacheWrite", "output"] as const;

export function cacheHitRate(data: { inputTokens: number; cacheRead: number; cacheWrite: number }): number | null {
  const total = data.inputTokens + data.cacheRead + data.cacheWrite;
  return total ? data.cacheRead / total : null;
}

function cacheSavings(m: AssistantMetric): number | null {
  const u = m.usage;
  const cached = (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
  if (!cached) return 0;
  if (!u.input || u.cost?.input == null || (u.cacheRead && u.cost.cacheRead == null) || (u.cacheWrite && u.cost.cacheWrite == null)) return null;
  return (cached * u.cost.input) / u.input - (u.cost.cacheRead ?? 0) - (u.cost.cacheWrite ?? 0);
}

export interface Aggregate {
  unpriced: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  costByType: number[];
  otherCost: number;
  cacheSavings: number | null;
  assistantErrors: number;
  interrupted: number;
  p95TtftMs: number | null;
  medianDurationMs: number | null;
  avgTtftMs: number | null;
  medianTtftMs: number | null;
  avgOutputTps: number | null;
  medianReadTps: number | null;
  toolCalls: number;
  toolErrors: number;
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function priced(m: AssistantMetric) {
  const total = m.usage.cost?.total;
  return m.priceKnown !== false && typeof total === "number" && Number.isFinite(total) && (m.priceKnown === true || total > 0);
}
export function aggregate(records: MetricRecord[]): Aggregate {
  const assistants = records.filter((r): r is AssistantMetric => r.type === "assistant");
  const a = assistants.map(deriveMetric);
  const t = records.filter((r): r is ToolMetric => r.type === "tool");
  const ttfts = a.map((d) => d.ttftMs).filter((x): x is number => x != null);
  const tps = a.map((d) => d.outputTps).filter((x): x is number => x != null);
  const reads = a.map((d) => d.readTps).filter((x): x is number => x != null);
  const known = assistants.filter(priced);
  const savings = known.map(cacheSavings).filter((value): value is number => value != null);
  const cost = known.reduce((s, d) => s + d.usage.cost!.total, 0);
  const costByType = costKinds.map((kind) => known.reduce((sum, r) => sum + (r.usage.cost?.[kind] ?? 0), 0));
  return {
    turns: a.length,
    unpriced: assistants.length - known.length,
    inputTokens: a.reduce((s, d) => s + d.inputTokens, 0),
    outputTokens: a.reduce((s, d) => s + d.outputTokens, 0),
    cacheRead: a.reduce((s, d) => s + d.cacheRead, 0),
    cacheWrite: a.reduce((s, d) => s + d.cacheWrite, 0),
    cost,
    costByType,
    otherCost: Math.max(0, cost - costByType.reduce((sum, value) => sum + value, 0)),
    cacheSavings: savings.length ? savings.reduce((sum, value) => sum + value, 0) : null,
    assistantErrors: assistants.filter((r) => r.stopReason === "error").length,
    interrupted: assistants.filter((r) => r.stopReason === "aborted").length,
    p95TtftMs: [...ttfts].sort((a, b) => a - b)[Math.ceil(ttfts.length * 0.95) - 1] ?? null,
    medianDurationMs: median(a.map((d) => d.durationMs)),
    avgTtftMs: ttfts.length ? ttfts.reduce((s, x) => s + x, 0) / ttfts.length : null,
    medianTtftMs: median(ttfts),
    avgOutputTps: tps.length ? tps.reduce((s, x) => s + x, 0) / tps.length : null,
    medianReadTps: median(reads),
    toolCalls: t.length,
    toolErrors: t.filter((x) => x.isError).length,
  };
}

export function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function recordTime(r: MetricRecord): number {
  return r.type === "assistant" ? r.endAt : r.at;
}

/** Bucket records per local day (YYYY-MM-DD). */
export function byDay(records: MetricRecord[]): Map<string, MetricRecord[]> {
  const m = new Map<string, MetricRecord[]>();
  for (const r of records) {
    const key = dayKey(recordTime(r));
    const arr = m.get(key) ?? [];
    arr.push(r);
    m.set(key, arr);
  }
  return m;
}

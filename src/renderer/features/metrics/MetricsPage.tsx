import { useEffect, useMemo, useState } from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import type { MetricsBundle } from "@shared/ipc";
import type { AssistantMetric, MetricRecord, ToolMetric } from "@shared/types";
import { aggregate, byDay, cacheHitRate, deriveMetric, estimateTtft, fitReadTps, linearFit, ttftPoints } from "@shared/metrics";
import { formatCost, formatDuration, formatRate, formatTokens } from "@shared/format";
import { invoke } from "../../lib/api";
import { useChat } from "../../stores/chat";
import { useUi } from "../../stores/ui";
import { Empty, Segmented, Spinner, Stat } from "../../components/primitives";
import { SidebarToggle } from "../sidebar/Sidebar";
import { LineSeries, OTHER, Scatter, SERIES, StackedColumns, type ScatterSeries } from "./charts";

type Range = "7" | "30" | "all";
type Rec = MetricsBundle["records"][number];

const modelColumns = [
  ["Answers"],
  ["TTFT", "Median time to first token"],
  ["Read", "Estimated input speed excluding fixed latency when possible, otherwise median input tokens divided by TTFT"],
  ["Output", "Average output tokens per second"],
  ["Tokens"],
  ["Cache hit"],
  ["Est. cost"],
  ["TTFT @10k", "Estimated time to first token for 10,000 uncached input tokens"],
] as const;

const tokenSeries = [
  { label: "Uncached input", color: SERIES[0] },
  { label: "Cache read", color: SERIES[2] },
  { label: "Cache write", color: "var(--series-cache-write)" },
  { label: "Output", color: SERIES[1] },
];
const percent = (ratio: number | null) => (ratio == null ? "–" : `${(ratio * 100).toFixed(1)}%`);
function costLabel(a: ReturnType<typeof aggregate>) {
  return a.unpriced === a.turns ? "Unavailable" : formatCost(a.cost) + (a.unpriced ? " (partial)" : "");
}
const emptyMetrics: MetricRecord[] = [];

function MetricsBody({ records: allRecords, showSessions }: { records: Rec[]; showSessions: boolean }) {
  const [provider, setProvider] = useState("");
  const [chartKind, setChartKind] = useState<"tokens" | "cost">("tokens");
  const providers = useMemo(() => [...new Set(allRecords.flatMap((r) => (r.type === "assistant" ? [r.provider] : [])))].filter(Boolean).sort(), [allRecords]);
  const selectedProvider = providers.includes(provider) ? provider : "";
  const records = useMemo(
    () => (selectedProvider ? allRecords.filter((r) => r.type === "assistant" && r.provider === selectedProvider) : allRecords),
    [allRecords, selectedProvider],
  );
  const navigate = useUi((u) => u.navigate);
  const agg = aggregate(records);
  const assistants = records
    .filter((r): r is AssistantMetric & { sessionId: string; sessionTitle: string } => r.type === "assistant")
    .sort((a, b) => a.endAt - b.endAt);
  const tools = records.filter((r): r is ToolMetric & { sessionId: string; sessionTitle: string } => r.type === "tool");
  const [speedKind, setSpeedKind] = useState<"output" | "read">("output");

  const days = useMemo(() => {
    const m = byDay(records);
    return [...m.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, recs]) => {
        const a = aggregate(recs);
        return { label, values: chartKind === "tokens" ? [a.inputTokens, a.cacheRead, a.cacheWrite, a.outputTokens] : [...a.costByType, a.otherCost] };
      });
  }, [records, chartKind]);

  const models = useMemo(() => {
    const m = new Map<string, AssistantMetric[]>();
    for (const r of assistants) {
      const k = `${r.provider}/${r.model}`;
      const group = m.get(k) ?? [];
      group.push(r);
      m.set(k, group);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [assistants]);

  const scatter: ScatterSeries[] = useMemo(() => {
    const top = models.slice(0, 3);
    const rest = models.slice(3).flatMap(([, rs]) => rs);
    const series: ScatterSeries[] = top.map(([k, rs], i) => {
      const pts = ttftPoints(rs);
      return { label: k, color: SERIES[i] as string, points: pts, fit: linearFit(pts) };
    });
    if (rest.length) series.push({ label: "Other models", color: OTHER, points: ttftPoints(rest), fit: null });
    return series;
  }, [models]);

  const speedSeries = (pick: (d: ReturnType<typeof deriveMetric>) => number | null) =>
    assistants
      .map((r) => ({ v: pick(deriveMetric(r)), r }))
      .filter((x) => x.v != null)
      .slice(-120)
      .map((x) => ({ y: x.v as number, label: `${new Date(x.r.endAt).toLocaleString()} · ${x.r.model}` }));
  const tps = speedSeries((d) => d.outputTps);
  const reads = speedSeries((d) => d.readTps);

  const toolStats = useMemo(() => {
    const m = new Map<string, { n: number; err: number; ms: number }>();
    for (const t of tools) {
      const s = m.get(t.toolName) ?? { n: 0, err: 0, ms: 0 };
      s.n++;
      if (t.isError) s.err++;
      s.ms += t.durationMs;
      m.set(t.toolName, s);
    }
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  }, [tools]);

  const sessions = useMemo(() => {
    const m = new Map<string, { title: string; recs: MetricRecord[] }>();
    for (const r of records) {
      const s = m.get(r.sessionId) ?? { title: r.sessionTitle, recs: [] };
      s.recs.push(r);
      m.set(r.sessionId, s);
    }
    return [...m.entries()]
      .map(([id, s]) => ({ id, title: s.title, agg: aggregate(s.recs) }))
      .sort((a, b) => b.agg.cost - a.agg.cost || b.agg.turns - a.agg.turns);
  }, [records]);

  if (!records.length) {
    return (
      <Empty icon={<BarChart3 size={32} />} title="No metrics yet">
        <span>Every answer records time to first token, token counts and output speed. Start a conversation to see them here.</span>
      </Empty>
    );
  }

  return (
    <>
      <section className="card usage-overview" aria-label="Usage overview">
        <div className="row wrap usage-header">
          <h3 className="grow">Usage overview</h3>
          {providers.length > 1 && (
            <select className="input sm" aria-label="Provider" value={selectedProvider} onChange={(e) => setProvider(e.target.value)}>
              <option value="">All providers</option>
              {providers.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          )}
          <Segmented
            size="sm"
            label="Daily usage metric"
            value={chartKind}
            onChange={setChartKind}
            options={[
              { value: "tokens", label: "Tokens" },
              { value: "cost", label: "Cost" },
            ]}
          />
        </div>
        <div className="usage-facts">
          <Stat
            label="Total tokens"
            value={formatTokens(agg.inputTokens + agg.cacheRead + agg.cacheWrite + agg.outputTokens)}
            sub={`${formatTokens(agg.outputTokens)} output`}
          />
          <Stat label="Cache hit rate" value={percent(cacheHitRate(agg))} sub={`${formatTokens(agg.cacheRead)} input tokens read from cache`} />
          <Stat
            label="Estimated API cost"
            value={costLabel(agg)}
            sub={
              agg.unpriced
                ? agg.unpriced + " answers without known prices"
                : agg.cacheSavings == null
                  ? "Cache savings unavailable"
                  : `${formatCost(Math.abs(agg.cacheSavings))} estimated cache ${agg.cacheSavings < 0 ? "premium" : "savings"}`
            }
          />
        </div>
        <StackedColumns
          label={chartKind === "tokens" ? "Daily token usage" : "Daily estimated API cost"}
          data={days}
          format={chartKind === "cost" ? formatCost : undefined}
          series={chartKind === "tokens" ? tokenSeries : [...tokenSeries, { label: "Unattributed", color: OTHER }]}
        />
      </section>
      <div className="stats usage-performance">
        <Stat label="Answers" value={agg.turns} sub={`${agg.assistantErrors} failed · ${agg.interrupted} interrupted`} />
        <Stat label="Median TTFT" value={formatDuration(agg.medianTtftMs)} sub={`p95 ${formatDuration(agg.p95TtftMs)}`} />
        <Stat label="Median duration" value={formatDuration(agg.medianDurationMs)} sub="per model request" />
        <Stat label="Read speed" value={formatRate(agg.medianReadTps)} sub="median input tokens ÷ TTFT" />
        <Stat label="Output speed" value={formatRate(agg.avgOutputTps)} sub="average stream throughput" />
      </div>
      <div className="grid-2 metrics-charts">
        <div className="card">
          <h3>Time to first token vs. input tokens</h3>
          <p className="sub">Each dot represents one answer. The lines show the estimated time for each model.</p>
          <Scatter series={scatter} xLabel="Uncached input tokens" yLabel="TTFT" fmtX={(n) => formatTokens(n)} fmtY={(n) => formatDuration(n)} />
        </div>
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <h3>{speedKind === "read" ? "Read speed per answer" : "Output speed per answer"}</h3>
            <Segmented
              size="sm"
              label="Speed"
              value={speedKind}
              onChange={setSpeedKind}
              options={[
                { value: "output", label: "Output" },
                { value: "read", label: "Read" },
              ]}
            />
          </div>
          <p className="sub">
            {speedKind === "read"
              ? `Input tokens read before the first token ÷ TTFT (tokens per second), latest ${reads.length} answers.`
              : `Observed stream throughput (tokens per second), latest ${tps.length} answers.`}
          </p>
          {(speedKind === "read" ? reads : tps).length ? (
            <LineSeries
              key={speedKind}
              points={speedKind === "read" ? reads : tps}
              fmtY={(n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n)}`)}
              label={speedKind === "read" ? "Read tokens per second" : "Output tokens per second"}
            />
          ) : (
            <div className="muted">Not enough data.</div>
          )}
        </div>
      </div>
      {!!providers.length && (
        <section className="card" aria-label="Provider totals">
          <h3>Provider totals</h3>
          <p className="sub">All providers for this period. Select a provider to filter. Partial costs include only known prices.</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,210px),1fr))", gap: 10 }}>
            {providers.map((name) => {
              const a = aggregate(allRecords.filter((r) => r.type === "assistant" && r.provider === name));
              return (
                <button
                  key={name}
                  className="provider-total"
                  aria-pressed={name === selectedProvider}
                  onClick={() => setProvider(name === selectedProvider ? "" : name)}
                >
                  <strong>{name}</strong>
                  <span>
                    {a.turns} answers · {costLabel(a)}
                  </span>
                  <span>
                    {formatTokens(a.inputTokens)} in · {formatTokens(a.outputTokens)} out · {formatTokens(a.cacheRead + a.cacheWrite)} cache
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      <section className="card model-comparison" aria-label="Models">
        <h3>Models</h3>
        <p className="sub">
          Read and output speeds are in tokens per second. Estimating time to first token at 10k input tokens requires at least five answers.
        </p>
        <div className="table-wrap">
          <table className="table" aria-label="Model performance">
            <thead>
              <tr>
                <th scope="col">Model</th>
                {modelColumns.map(([label, hint]) => (
                  <th key={label} scope="col" className="num" title={hint}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {models.map(([k, rs]) => {
                const a = aggregate(rs);
                const fit = linearFit(ttftPoints(rs));
                const values = [
                  a.turns,
                  formatDuration(a.medianTtftMs),
                  formatRate(fitReadTps(fit) ?? a.medianReadTps).replace(" tok/s", ""),
                  a.avgOutputTps ? Math.round(a.avgOutputTps) : "–",
                  formatTokens(a.inputTokens + a.cacheRead + a.cacheWrite + a.outputTokens),
                  percent(cacheHitRate(a)),
                  costLabel(a),
                  formatDuration(estimateTtft(fit, 10_000)),
                ];
                return (
                  <tr key={k}>
                    <td className="mono">{k}</td>
                    {modelColumns.map(([label, hint], i) => (
                      <td key={label} className="num" data-label={label} title={hint}>
                        {values[i]}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <div className="grid-2 metrics-details">
        {!selectedProvider && (
          <div className="card">
            <h3>Tools</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th className="num">Calls</th>
                    <th className="num">Avg time</th>
                    <th className="num">Errors</th>
                  </tr>
                </thead>
                <tbody>
                  {toolStats.map(([name, s]) => (
                    <tr key={name}>
                      <td className="mono">{name}</td>
                      <td className="num">{s.n}</td>
                      <td className="num">{formatDuration(s.ms / s.n)}</td>
                      <td className="num">{s.err ? `${s.err} (${Math.round((s.err / s.n) * 100)}%)` : "0"}</td>
                    </tr>
                  ))}
                  {!toolStats.length && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No tool calls yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {showSessions && (
          <div className="card">
            <h3>Sessions</h3>
            <div className="table-wrap" style={{ marginTop: 8 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th className="num">Answers</th>
                    <th className="num">Tokens</th>
                    <th className="num">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.slice(0, 30).map((s) => (
                    <tr key={s.id} className="click-row" onClick={() => navigate({ kind: "session", id: s.id })}>
                      <td>{s.title}</td>
                      <td className="num">{s.agg.turns}</td>
                      <td className="num">{formatTokens(s.agg.inputTokens + s.agg.cacheRead + s.agg.cacheWrite + s.agg.outputTokens)}</td>
                      <td className="num">{costLabel(s.agg)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function useMetrics(sessionId: string | undefined, range: Range) {
  const [data, setData] = useState<Rec[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const sinceMs = range === "all" ? undefined : Date.now() - Number(range) * 86_400_000;
    let active = true;
    void invoke("metrics:query", { sessionId, sinceMs })
      .then((b) => {
        if (active) setData(b.records);
      })
      .catch(() => {
        if (active) setData([]);
      });
    return () => {
      active = false;
    };
  }, [sessionId, range, tick]);
  return { data, refresh: () => setTick((t) => t + 1) };
}

export function MetricsPage() {
  const [range, setRange] = useState<Range>("30");
  const { data, refresh } = useMetrics(undefined, range);
  return (
    <>
      <div className="page-head">
        <SidebarToggle />
        <BarChart3 size={18} className="accent-text" />
        <h1 className="grow">Metrics</h1>
        <Segmented
          label="Time range"
          size="sm"
          value={range}
          onChange={setRange}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "all", label: "All" },
          ]}
        />
        <button className="icon-btn" aria-label="Refresh" onClick={refresh}>
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="page">
        <div className="page-inner">{data ? <MetricsBody records={data} showSessions /> : <Spinner />}</div>
      </div>
    </>
  );
}

export function SessionMetrics({ sessionId }: { sessionId: string }) {
  const metrics = useChat((chat) => chat.sessions[sessionId]?.metrics ?? emptyMetrics);
  const data = useMemo(() => metrics.map((record) => ({ ...record, sessionId, sessionTitle: "" })), [metrics, sessionId]);
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <div className="row">
          <h2 className="view-title grow">Session metrics</h2>
        </div>
        <MetricsBody records={data} showSessions={false} />
      </div>
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import { BarChart3, RefreshCw } from "lucide-react";
import { summarizeMetrics, type MetricsReport } from "@shared/metrics-report";
import type { MetricRecord } from "@shared/types";
import { type Aggregate, cacheHitRate, estimateTtft, fitReadTps } from "@shared/metrics";
import { formatCost, formatDuration, formatRate, formatTokens } from "@shared/format";
import { invoke } from "../../lib/api";
import { useChat } from "../../stores/chat";
import { useUi } from "../../stores/ui";
import { Empty, Segmented, Spinner, Stat } from "../../components/primitives";
import { SidebarToggle } from "../sidebar/Sidebar";
import { LineSeries, OTHER, Scatter, SERIES, StackedColumns, type ScatterSeries } from "./charts";

type Range = "7" | "30" | "all";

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
function costLabel(a: Aggregate) {
  return a.unpriced === a.turns ? "Unavailable" : formatCost(a.cost) + (a.unpriced ? " (partial)" : "");
}
const emptyMetrics: MetricRecord[] = [];

function MetricsBody({ report, showSessions, setProvider }: { report: MetricsReport; showSessions: boolean; setProvider: (name: string) => void }) {
  const { providerStats, selectedProvider, agg, days, models, toolStats, sessions } = report;
  const providers = [...providerStats.keys()].sort();
  const [chartKind, setChartKind] = useState<"tokens" | "cost">("tokens");
  const navigate = useUi((u) => u.navigate);
  const [speedKind, setSpeedKind] = useState<"output" | "read">("output");
  const scatter = useMemo(() => {
    const series: ScatterSeries[] = [];
    for (const [index, { label, coordinates, fit }] of models.entries()) {
      if (index < 3) series.push({ label, points: [], fit, color: SERIES[index]! });
      else if (index === 3) series.push({ label: "Other models", color: OTHER, points: [], fit: null });
      const { points } = series[Math.min(index, 3)]!;
      for (let i = 0; i < coordinates.length; i += 2) points.push({ x: coordinates[i]!, y: coordinates[i + 1]! });
    }
    return series;
  }, [models]);
  const speed = useMemo(
    () => report.speed[speedKind].map(({ y, at, model }) => ({ y, label: new Date(at).toLocaleString() + " · " + model })),
    [report.speed, speedKind],
  );

  if (!report.count) {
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
          data={days.map(({ label, stats: a }) => ({
            label,
            values: chartKind === "tokens" ? [a.inputTokens, a.cacheRead, a.cacheWrite, a.outputTokens] : [...a.costByType, a.otherCost],
          }))}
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
              ? `Input tokens read before the first token ÷ TTFT (tokens per second), latest ${speed.length} answers.`
              : `Observed stream throughput (tokens per second), latest ${speed.length} answers.`}
          </p>
          {speed.length ? (
            <LineSeries
              key={speedKind}
              points={speed}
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
              const a = providerStats.get(name)!;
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
              {models.map(({ label: k, agg: a, fit }) => {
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

export function MetricsPage() {
  const [range, setRange] = useState<Range>("30");
  const [provider, setProvider] = useState("");
  const [data, setData] = useState<MetricsReport>();
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    const sinceMs = range === "all" ? undefined : Date.now() - Number(range) * 86_400_000;
    void invoke("metrics:query", { sinceMs, provider })
      .then((report) => {
        if (!active) return;
        setFailed(false);
        setData(report);
        if (report.selectedProvider !== provider) setProvider(report.selectedProvider);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [provider, range, tick]);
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
        <button className="icon-btn" aria-label="Refresh" onClick={() => setTick((t) => t + 1)}>
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="page">
        <div className="page-inner">
          {failed ? (
            <p role="alert">Could not load metrics. Try Refresh.</p>
          ) : data ? (
            <MetricsBody report={data} setProvider={setProvider} showSessions />
          ) : (
            <Spinner />
          )}
        </div>
      </div>
    </>
  );
}

export function SessionMetrics({ sessionId }: { sessionId: string }) {
  const metrics = useChat((chat) => chat.sessions[sessionId]?.metrics ?? emptyMetrics);
  const [provider, setProvider] = useState("");
  const data = useMemo(() => summarizeMetrics([{ id: sessionId, title: "", records: metrics }], provider, undefined, false), [metrics, provider, sessionId]);
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <div className="row">
          <h2 className="view-title grow">Session metrics</h2>
        </div>
        <MetricsBody report={data} setProvider={setProvider} showSessions={false} />
      </div>
    </div>
  );
}

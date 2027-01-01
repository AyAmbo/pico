// Small SVG chart components (no chart library). Marks follow the dataviz method:
// thin marks, rounded data-ends, hairline grid, legend for >=2 series, hover tooltips.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./charts.css";

/** Validated categorical slots (light / dark) — fixed order, never cycled. */
export const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"] as const;
export const OTHER = "var(--series-other)";

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

export function compact(n: number): string {
  if (n >= 1_000_000) return `${+(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return n.toLocaleString();
  return String(+n.toFixed(2));
}

interface Tip {
  x: number;
  y: number;
  content: ReactNode;
}

// Use the card's actual width so SVG tick labels retain their font size
// when the sidebar is dragged or the interface scale changes.
function useChart() {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const node = wrap.current!;
    const measure = () => setWidth(Math.max(1, node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [tip, setTip] = useState<Tip | null>(null);
  const el = tip ? (
    <div className="viz-tip" style={{ left: Math.min(tip.x, Math.max(0, width - 230)), top: tip.y }}>
      {tip.content}
    </div>
  ) : null;
  return { wrap, width, tip: el, setTip };
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  if (items.length < 2) return null;
  return (
    <div className="viz-legend">
      {items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

const H = 220;
const PAD = { l: 59, r: 18, t: 10, b: 26 };

/** Stacked columns per category (e.g. tokens per day). */
export function StackedColumns({
  data,
  series,
  format = compact,
  label = "Column chart",
}: {
  data: { label: string; values: number[] }[];
  series: { label: string; color: string }[];
  format?: (value: number) => string;
  label?: string;
}) {
  const { wrap, width: W, tip, setTip } = useChart();
  const max = niceMax(
    data.reduce(
      (max, d) =>
        Math.max(
          max,
          d.values.reduce((a, b) => a + b, 0),
        ),
      0,
    ),
  );
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const band = iw / Math.max(1, data.length);
  const bw = Math.min(24, band * 0.6);
  const y = (v: number) => PAD.t + ih - (v / max) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const labelEvery = Math.ceil(data.length / Math.max(1, Math.floor(iw / 56)));
  return (
    <div className="viz" ref={wrap}>
      <Legend items={series} />
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onMouseLeave={() => setTip(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="viz-grid" />
            <text x={PAD.l - 6} y={y(t) + 4} className="viz-axis" textAnchor="end">
              {format(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const cx = PAD.l + band * i + band / 2;
          let acc = 0;
          const segs = d.values.map((v, si) => {
            const y0 = y(acc);
            acc += v;
            const y1 = y(acc);
            return { si, y0, y1 };
          });
          const top = segs.filter((s) => s.y0 - s.y1 > 0).at(-1);
          return (
            <g
              key={d.label}
              onMouseMove={(e) => {
                const r = wrap.current?.getBoundingClientRect();
                if (!r) return;
                setTip({
                  x: e.clientX - r.left + 12,
                  y: e.clientY - r.top - 10,
                  content: (
                    <>
                      <b>{d.label}</b>
                      {series.map((s, si) => (
                        <div key={s.label}>
                          <i style={{ background: s.color }} /> {s.label}: {format(d.values[si] ?? 0)}
                        </div>
                      ))}
                    </>
                  ),
                });
              }}
            >
              <rect x={cx - band / 2} y={PAD.t} width={band} height={ih} fill="transparent" />
              {segs.map((s) => {
                const h = Math.max(0, s.y0 - s.y1 - (s === top ? 0 : 2));
                if (h <= 0) return null;
                const r = s === top ? Math.min(4, h) : 0;
                const x0 = cx - bw / 2;
                const yTop = s.y1 + (s === top ? 0 : 2);
                return (
                  <path
                    key={s.si}
                    fill={series[s.si]?.color}
                    d={`M${x0},${yTop + h} V${yTop + r} Q${x0},${yTop} ${x0 + r},${yTop} H${x0 + bw - r} Q${x0 + bw},${yTop} ${x0 + bw},${yTop + r} V${yTop + h} Z`}
                  />
                );
              })}
              {i % labelEvery === 0 && (
                <text x={cx} y={H - 8} className="viz-axis" textAnchor="middle">
                  {d.label.slice(5)}
                </text>
              )}
            </g>
          );
        })}
        <line x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} className="viz-base" />
      </svg>
      {tip}
    </div>
  );
}

export interface ScatterSeries {
  label: string;
  color: string;
  points: { x: number; y: number; meta?: string }[];
  fit?: { intercept: number; slope: number } | null;
}

/** Scatter with optional regression lines (TTFT vs input tokens). */
export function Scatter({
  series,
  xLabel,
  yLabel,
  fmtX,
  fmtY,
}: {
  series: ScatterSeries[];
  xLabel: string;
  yLabel: string;
  fmtX: (n: number) => string;
  fmtY: (n: number) => string;
}) {
  const { wrap, width: W, tip, setTip } = useChart();
  const iw = W - PAD.l - PAD.r;
  const { xMax, yMax, sx, sy, paths } = useMemo(() => {
    let x = 1,
      y = 1,
      count = 0;
    for (const { points } of series) {
      count += points.length;
      for (const p of points) {
        x = Math.max(x, p.x);
        y = Math.max(y, p.y);
      }
    }
    const xMax = niceMax(x),
      yMax = niceMax(y);
    const ih = H - PAD.t - PAD.b;
    const sx = (v: number) => PAD.l + (v / xMax) * iw;
    const sy = (v: number) => PAD.t + ih - (v / yMax) * ih;
    // In a dense plot, draw one round-ended subpath per answer in a single
    // SVG node per series. The original points remain available for hover.
    const paths = count > 1000 ? series.map(({ points }) => points.map((p) => `M${sx(p.x).toFixed(1)} ${sy(p.y).toFixed(1)}h.01`).join("")) : null;
    return { xMax, yMax, sx, sy, paths };
  }, [series, iw]);
  function hover(e: React.MouseEvent<SVGGraphicsElement>, s: ScatterSeries, point?: ScatterSeries["points"][number]) {
    const r = wrap.current?.getBoundingClientRect();
    if (!r) return;
    if (!point) {
      const bounds = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
      if (!bounds) return;
      const x = ((e.clientX - bounds.left) * W) / bounds.width;
      const y = ((e.clientY - bounds.top) * H) / bounds.height;
      let nearest = Infinity;
      for (const p of s.points) {
        const d = (sx(p.x) - x) ** 2 + (sy(p.y) - y) ** 2;
        if (d < nearest) {
          nearest = d;
          point = p;
        }
      }
      if (!point) return;
    }
    setTip({
      x: e.clientX - r.left + 12,
      y: e.clientY - r.top - 10,
      content: (
        <>
          <b>{s.label}</b>
          <div>
            {xLabel}: {fmtX(point.x)}
          </div>
          <div>
            {yLabel}: {fmtY(point.y)}
          </div>
          {point.meta && <div className="muted">{point.meta}</div>}
        </>
      ),
    });
  }
  const ticks = iw < 255 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="viz" ref={wrap}>
      <Legend items={series.map((s) => ({ label: s.label, color: s.color }))} />
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${yLabel} by ${xLabel}`} onMouseLeave={() => setTip(null)}>
        {ticks.map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(f * yMax)} y2={sy(f * yMax)} className="viz-grid" />
            <text x={PAD.l - 6} y={sy(f * yMax) + 4} className="viz-axis" textAnchor="end">
              {fmtY(f * yMax)}
            </text>
            <text x={sx(f * xMax)} y={H - 8} className="viz-axis" textAnchor={f === 0 ? "start" : f === 1 ? "end" : "middle"}>
              {fmtX(f * xMax)}
            </text>
          </g>
        ))}
        {series.map(
          (s) =>
            s.fit && (
              <line
                key={`fit-${s.label}`}
                x1={sx(0)}
                y1={sy(Math.max(0, s.fit.intercept))}
                x2={sx(xMax)}
                y2={sy(Math.min(yMax, Math.max(0, s.fit.intercept + s.fit.slope * xMax)))}
                stroke={s.color}
                className="viz-fit"
              />
            ),
        )}
        {series.map((s, j) =>
          paths ? (
            <path
              key={s.label}
              d={paths[j]}
              fill="none"
              style={{ stroke: s.color, strokeWidth: 7 }}
              strokeLinecap="round"
              className="viz-dot"
              onMouseMove={(e) => hover(e, s)}
            />
          ) : (
            s.points.map((p, i) => (
              <circle key={`${s.label}${i}`} cx={sx(p.x)} cy={sy(p.y)} r={4.5} fill={s.color} className="viz-dot" onMouseMove={(e) => hover(e, s, p)} />
            ))
          ),
        )}
        <line x1={PAD.l} x2={W - PAD.r} y1={sy(0)} y2={sy(0)} className="viz-base" />
      </svg>
      <div className="viz-xlabel">{xLabel}</div>
      {tip}
    </div>
  );
}

/** Single-series line over sequence (e.g. tok/s per answer). */
export function LineSeries({ points, fmtY, label }: { points: { y: number; label: string }[]; fmtY: (n: number) => string; label: string }) {
  const { wrap, width: W, tip, setTip } = useChart();
  const [hover, setHover] = useState<number | null>(null);
  const yMax = niceMax(Math.max(1, ...points.map((p) => p.y)));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const sx = (i: number) => PAD.l + (points.length <= 1 ? iw / 2 : (i / (points.length - 1)) * iw);
  const sy = (v: number) => PAD.t + ih - (v / yMax) * ih;
  const d = useMemo(() => points.map((p, i) => `${i ? "L" : "M"}${sx(i).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" "), [points, yMax, W]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="viz" ref={wrap}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={label}
        onMouseLeave={() => {
          setTip(null);
          setHover(null);
        }}
        onMouseMove={(e) => {
          const svg = e.currentTarget.getBoundingClientRect();
          const xv = ((e.clientX - svg.left) / svg.width) * W;
          const i = Math.max(0, Math.min(points.length - 1, Math.round(((xv - PAD.l) / iw) * (points.length - 1))));
          const p = points[i];
          const r = wrap.current?.getBoundingClientRect();
          if (!p || !r) return;
          setHover(i);
          setTip({
            x: e.clientX - r.left + 12,
            y: e.clientY - r.top - 10,
            content: (
              <>
                <b>{p.label}</b>
                <div>{fmtY(p.y)}</div>
              </>
            ),
          });
        }}
      >
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(f * yMax)} y2={sy(f * yMax)} className="viz-grid" />
            <text x={PAD.l - 6} y={sy(f * yMax) + 4} className="viz-axis" textAnchor="end">
              {fmtY(f * yMax)}
            </text>
          </g>
        ))}
        <path d={`${d} L${sx(points.length - 1)},${sy(0)} L${sx(0)},${sy(0)} Z`} fill={SERIES[0]} opacity={0.1} />
        <path d={d} fill="none" stroke={SERIES[0]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {hover != null && points[hover] && (
          <>
            <line x1={sx(hover)} x2={sx(hover)} y1={PAD.t} y2={PAD.t + ih} className="viz-cross" />
            <circle cx={sx(hover)} cy={sy(points[hover].y)} r={4.5} fill={SERIES[0]} className="viz-dot" />
          </>
        )}
        {points.length > 0 && <circle cx={sx(points.length - 1)} cy={sy(points.at(-1)!.y)} r={4.5} fill={SERIES[0]} className="viz-dot" />}
        <line x1={PAD.l} x2={W - PAD.r} y1={sy(0)} y2={sy(0)} className="viz-base" />
      </svg>
      {tip}
    </div>
  );
}

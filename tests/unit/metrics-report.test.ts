import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished } from "vitest";
import { aggregate, byDay, linearFit, ttftPoints } from "@shared/metrics";
import type { AssistantMetric, MetricRecord } from "@shared/types";
import { summarizeMetrics } from "@shared/metrics-report";
import { MetricsCache } from "../../src/main/sessions/metrics-cache";

function answer(i: number, provider = "local"): AssistantMetric {
  const time = 1700000000000 + i * 1000000;
  return {
    type: "assistant",
    messageTs: time,
    provider,
    model: "sample",
    requestStart: time,
    firstTokenAt: time + 100 + i,
    endAt: time + 10000,
    usage: { input: i * 100, output: 20, cacheRead: 100, cacheWrite: 10, cost: { input: 0.03, output: 0.01, total: 0.04 } },
  };
}
it("keeps all points, costs, fits, provider totals and the latest 120 speed readings", () => {
  const answers = Array.from({ length: 4500 }, (_, i) => answer(i + 1));
  const other = { ...answer(3, "other"), priceKnown: false };
  const calls: MetricRecord[] = [{ type: "tool", toolName: "read", durationMs: 37, isError: true, at: other.endAt }];
  const records = [...answers, ...calls, other];
  const sources = [
    { id: "one", title: "One", records: answers },
    { id: "two", title: "Two", records: [...calls, other] },
  ];
  const result = summarizeMetrics(sources);
  expect(result.agg).toEqual(aggregate(records));
  expect(result.days).toEqual([...byDay(records)].map(([label, rows]) => ({ label, stats: aggregate(rows) })));
  expect(result.sessions.map((s) => s.agg)).toEqual([aggregate(answers), aggregate([...calls, other])]);
  const points = ttftPoints(answers);
  expect([...result.models[0]!.coordinates]).toEqual(points.flatMap((p) => [p.x, p.y]));
  expect(result.models[0]!.fit).toEqual(linearFit(points));
  expect(result.toolStats).toEqual([["read", { n: 1, err: 1, ms: 37 }]]);
  expect(result.speed.read.length).toBe(120);
  expect(result.speed.output[0]?.at).toBe(answers.at(-120)!.endAt);
  const filtered = summarizeMetrics(sources, "other");
  expect(filtered.agg).toEqual(aggregate([other]));
  expect(filtered.sessions.map((s) => s.id)).toEqual(["two"]);
  expect(filtered.toolStats).toEqual([]);
  expect(filtered.providerStats).toEqual(result.providerStats);
});

it("reuses unchanged data and invalidates on range changes, append, rename, rewrite, replacement, truncation and removal", () => {
  const root = mkdtempSync(join(tmpdir(), "pico-metrics-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const session = join(root, "sessions/test");
  const file = join(session, "state/metrics.jsonl");
  mkdirSync(join(session, "state"), { recursive: true });
  const save = (title: string) => writeFileSync(join(session, "session.json"), JSON.stringify({ id: "test", title, runtime: "container" }));
  save("First");
  const line = (n: number) => JSON.stringify(answer(n)) + "\n";
  writeFileSync(file, "bad\n" + line(1) + line(2).trim());
  const cache = new MetricsCache(root);
  const a = cache.query({});
  expect(a.count).toBe(1);
  expect(cache.query({ sinceMs: answer(1).endAt })).toBe(a);
  expect(cache.query({ sinceMs: answer(1).endAt + 1 }).count).toBe(0);
  appendFileSync(file, "\n");
  expect(cache.query({}).count).toBe(2);
  save("Changed");
  expect(cache.query({}).sessions[0]?.title).toBe("Changed");
  writeFileSync(file, line(5));
  expect(cache.query({}).agg.inputTokens).toBe(500);
  writeFileSync(file, line(6));
  expect(cache.query({}).agg.inputTokens).toBe(600);
  writeFileSync(file + ".new", line(7));
  renameSync(file + ".new", file);
  expect(cache.query({}).agg.inputTokens).toBe(700);
  renameSync(file, file + ".old");
  symlinkSync(file + ".old", file);
  expect(cache.query({}).count).toBe(0);
  rmSync(session, { recursive: true });
  expect(cache.query({}).count).toBe(0);
});

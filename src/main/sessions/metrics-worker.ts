import { parentPort, workerData } from "node:worker_threads";
import type { MetricsQuery } from "@shared/ipc";
import { MetricsCache } from "./metrics-cache";

const cache = new MetricsCache(workerData);
parentPort!.on("message", ({ id, query }: { id: number; query: MetricsQuery }) => {
  const started = performance.now();
  const report = cache.query(query);
  parentPort!.postMessage({ id, report, computeMs: Math.round(performance.now() - started) });
});

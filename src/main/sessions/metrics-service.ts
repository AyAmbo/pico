import { Worker } from "node:worker_threads";
import type { MetricsQuery } from "@shared/ipc";
import type { MetricsReport } from "@shared/metrics-report";
import { logger } from "../core/log";
const log = logger("metrics");

// One short-lived worker per active profile. It never accepts a path from
// the renderer and never sends raw session records to the desktop.
export class MetricsService {
  private worker?: Worker;
  private idle?: NodeJS.Timeout;
  private next = 0;
  private requests = new Map<number, { start: number; resolve: (report: MetricsReport) => void; reject: (e: Error) => void }>();
  query(profile: string, query: MetricsQuery): Promise<MetricsReport> {
    clearTimeout(this.idle);
    if (!this.worker) {
      const worker = new Worker(new URL("./metrics-worker.js", import.meta.url), { workerData: profile });
      this.worker = worker;
      worker.on("message", ({ id, report, computeMs }) => {
        if (this.worker !== worker) return;
        const request = this.requests.get(id);
        if (!request) return;
        this.requests.delete(id);
        log.debug("Profile summary", { computeMs, totalMs: Math.round(performance.now() - request.start) });
        request.resolve(report);
        if (!this.requests.size) this.idle = setTimeout(() => this.close(), 60000);
      });
      worker.on("error", (err) => {
        if (this.worker === worker) {
          log.warn("Profile summary failed", err);
          this.close();
        }
      });
      worker.on("exit", () => {
        if (this.worker === worker) this.close();
      });
    }
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.requests.set(id, { resolve, reject, start: performance.now() });
      this.worker!.postMessage({ id, query });
    });
  }
  close() {
    clearTimeout(this.idle);
    const worker = this.worker;
    this.worker = undefined;
    void worker?.terminate();
    for (const r of this.requests.values()) r.reject(new Error("Metrics request closed."));
    this.requests.clear();
  }
}

import { useEffect, useState } from "react";
import type { MetricRecord } from "@shared/types";
import { invoke } from "../../lib/api";

/** All metric records of the active profile (for TTFT estimates); refreshed every 30 s. */
export function useAllMetrics(): MetricRecord[] {
  const [records, setRecords] = useState<MetricRecord[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      void invoke("metrics:query", {})
        .then((b) => alive && setRecords(b.records))
        .catch(() => undefined);
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return records;
}

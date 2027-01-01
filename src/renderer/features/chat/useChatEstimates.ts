import { useEffect, useState } from "react";
import { CHAT_ESTIMATE_REFRESH_MS, type LinearFit } from "@shared/metrics";
import { invoke } from "../../lib/api";

/** Only the per-model fits cross IPC. Profile Metrics has its own background reader. */
export function useChatEstimates() {
  const [fits, setFits] = useState(() => new Map<string, LinearFit>());
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const load = async () => {
      try {
        const entries = await invoke("metrics:estimates", undefined);
        if (alive) setFits(new Map(entries));
      } catch {
        // Estimates are optional. Keep the last result and retry on the next refresh.
      }
      if (alive) timer = window.setTimeout(load, CHAT_ESTIMATE_REFRESH_MS);
    };
    void load();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);
  return fits;
}

import { createContext, useContext, useEffect, useState } from "react";
import { Clock } from "lucide-react";
import { activeTime, elapsed, type TurnClock } from "@shared/turns";
import { formatDuration } from "@shared/format";
import type { StreamState } from "@shared/ipc";

export const Timing = createContext<{ clock?: TurnClock; durations: Map<string, number> }>({ durations: new Map() });

// Only mounted clocks tick. The transcript never rerenders on a timer.
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return now;
}
function ToolTimer({ start, clock }: { start: number; clock?: TurnClock }) {
  const now = useNow();
  return <span className="tool-dur running-time">{elapsed(activeTime(clock, now) - start)}</span>;
}
export function ToolDuration({ startedAt, duration, toolId }: { startedAt?: number; duration?: number; toolId?: string }) {
  const { clock, durations } = useContext(Timing);
  if (startedAt != null) return <ToolTimer start={startedAt} clock={toolId ? clock : undefined} />;
  const value = duration ?? (toolId ? durations.get(toolId) : undefined);
  return value != null ? <span className="tool-dur">{formatDuration(value)}</span> : null;
}
export function WorkingTime({ clock, stream }: { clock: TurnClock; stream: StreamState | null }) {
  const now = useNow();
  const current = activeTime(clock, now);
  const active = elapsed(current - clock.startedAt);
  const tools = stream?.runningTools.length ?? 0;
  const stage =
    clock.blockedAt != null
      ? (clock.blocked === "paused" ? "Paused" : "Waiting for input") + " · " + elapsed(now - clock.blockedAt)
      : clock.compactingAt != null
        ? "Compacting · " + elapsed(current - clock.compactingAt)
        : tools > 1
          ? tools + " tools running · " + elapsed(current - Math.min(...stream!.runningTools.map((t) => t.activeStart ?? current)))
          : stream?.thinkingAt != null
            ? "Thinking · " + elapsed(current - stream.thinkingAt)
            : null;
  const quiet = now - (stream?.lastActivity ?? stream?.startedAt ?? clock.startedAt);
  const detail = [clock.pausedMs ? "Paused " + elapsed(clock.pausedMs) : "", clock.waitingMs ? "Waiting " + elapsed(clock.waitingMs) : ""]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="working-time" title={detail || "Time working, excluding pauses and approvals"}>
      <Clock size={13} />
      Working · {active}
      {stage && <span>{stage}</span>}
      {!clock.blocked && quiet >= 15000 && <span>Last activity {elapsed(quiet)} ago</span>}
    </div>
  );
}

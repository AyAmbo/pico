import { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { SessionSummary } from "@shared/types";
import { Spinner } from "../../components/primitives";
import { invoke } from "../../lib/api";

export function RuntimeError({ session }: { session: SessionSummary }) {
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string>();
  const retry = async () => {
    setRetrying(true);
    try {
      await invoke("session:restartRuntime", { sessionId: session.id });
    } catch (err) {
      // Keep errors from the request and from session status in one place.
      setError((err as Error).message);
    } finally {
      setRetrying(false);
    }
  };
  return (
    <div className="banner danger" role="alert">
      <span className="grow" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {error ?? session.statusDetail}
      </span>
      <button className="btn sm" aria-label="Retry" disabled={retrying} onClick={() => void retry()}>
        {retrying ? <Spinner /> : <RefreshCw size={14} />} Retry
      </button>
    </div>
  );
}

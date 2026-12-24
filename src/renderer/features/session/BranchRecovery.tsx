import { GitBranch, RefreshCw } from "lucide-react";
import type { SessionSummary } from "@shared/types";
import { confirmDialog } from "../../components/dialogs";
import { call } from "../../lib/api";
import { useUi } from "../../stores/ui";

export function BranchRecovery({ session }: { session: SessionSummary }) {
  const setViewMode = useUi((u) => u.setViewMode);
  const sessionId = session.id;
  const recover = async () => {
    const confirmed = await confirmDialog({
      title: "Open the latest branch?",
      message:
        "Chat will open at the last entry in this transcript. It may be on a different branch. All history is kept and no prompt is sent. Check the conversation before continuing. You can choose another branch with /tree.",
      confirmLabel: "Open latest branch",
    });
    if (!confirmed) return;
    const result = await call("session:recoverBranch", { sessionId }, "Could not open the latest branch");
    if (result?.ok) setViewMode(sessionId, "chat");
  };
  return (
    <div className="banner warn" role="alert" style={{ flexWrap: "wrap" }}>
      <span className="grow" style={{ flexBasis: "16rem" }}>
        {session.statusDetail ?? "Choose how to reopen this conversation."}
      </span>
      <button
        className="btn sm"
        onClick={() => {
          setViewMode(sessionId, "chat");
          void call("session:start", { sessionId }, "Could not restore the saved branch");
        }}
      >
        <RefreshCw size={14} /> Retry
      </button>
      <button className="btn sm primary" onClick={() => void recover()}>
        <GitBranch size={14} /> Open latest branch
      </button>
    </div>
  );
}

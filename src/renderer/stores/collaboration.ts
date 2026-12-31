import { create } from "zustand";
import type { SessionSummary } from "@shared/types";
import { type CollaborationSnapshot, type PicoChange, moveImpacts, groupFor } from "@shared/collaboration";
import { call, invoke } from "../lib/api";
import { confirmDialog } from "../components/dialogs";
import { useApp } from "./app";
export const useCollaboration = create<{ data: CollaborationSnapshot | null; organize?: { sessionId?: string; groupId?: string } }>(() => ({ data: null }));
export const organize = (sessionId?: string, groupId?: string) => useCollaboration.setState({ organize: { sessionId, groupId } });
let seq = 0;
export function refreshCollaboration() {
  const n = ++seq,
    profile = useApp.getState().state?.activeProfile?.id;
  if (useCollaboration.getState().data?.profileId !== profile) useCollaboration.setState({ data: null, organize: undefined });
  if (profile)
    void invoke("pico:get", undefined)
      .then((d) => {
        if (n === seq && d.profileId === profile) useCollaboration.setState({ data: d });
      })
      .catch(() => undefined);
}
export async function inheritGroup(parent: string, child: SessionSummary) {
  const data = useCollaboration.getState().data;
  const group = data && groupFor(data, parent);
  if (group) await changePico({ kind: "move", sessionId: child.id, id: group.id }, child);
}
export async function changePico(change: PicoChange, newSession?: SessionSummary) {
  const data = useCollaboration.getState().data;
  if (!data) return;
  const { sessions, state } = useApp.getState();
  if (data.profileId !== state?.activeProfile?.id) return;
  if (change.kind === "move" || change.kind === "moveMany" || change.kind === "create" || change.kind === "remove") {
    const list = newSession && !sessions.some((s) => s.id === newSession.id) ? [...sessions, newSession] : sessions;
    const impacts = moveImpacts(data, change, list);
    if (impacts.length && !(await confirmDialog({ title: "Changing session access", message: impacts.join("\n"), confirmLabel: "Apply changes" }))) return;
  }
  const result = await call("pico:change", { profileId: data.profileId, change });
  if (result && useApp.getState().state?.activeProfile?.id === result.profileId) {
    ++seq;
    useCollaboration.setState({ data: result });
    return result;
  }
}
export const SESSION_MIME = "application/x-pico-session";
export const GROUP_MIME = "application/x-pico-group";

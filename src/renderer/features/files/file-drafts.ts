import { moveGroup, sharedWorkspace, type Collaboration, type GroupChange } from "@shared/collaboration";
import { sharedDraftDialog } from "../../components/dialogs";
import { toast } from "../../stores/ui";
import { invoke } from "../../lib/api";
import { create } from "zustand";
import type { FileScope } from "@shared/ipc";
import type { FileRoot } from "@shared/types";
import { useApp } from "../../stores/app";

// Retain dirty buffers in this window only. Keep the original text for the
// conditional write even after navigating away and reading a newer version.
export type FileDraft = { session: string; root: FileRoot; rel: string; original: string; text: string };
export const useFileDrafts = create(() => new Map<string, FileDraft>());

export function fileScopeKey(source: FileScope) {
  return "sessionId" in source ? source.sessionId : "group:" + source.groupId;
}

export function useDraftSession(id: string) {
  return useApp((s) => JSON.stringify([s.state?.activeProfile?.id, id]));
}

export function fileKey(session: string, root: FileRoot, rel: string) {
  return JSON.stringify([session, root.id, root.hostPath, rel]);
}

export function updateDraft(draft: FileDraft) {
  const key = fileKey(draft.session, draft.root, draft.rel);
  const next = new Map(useFileDrafts.getState());
  if (draft.text === draft.original) next.delete(key);
  else next.set(key, draft);
  useFileDrafts.setState(next, true);
}

export function discardDrafts(drafts: FileDraft[]) {
  const next = new Map(useFileDrafts.getState());
  for (const draft of drafts) {
    const key = fileKey(draft.session, draft.root, draft.rel);
    // A previous save can complete after the user has resumed editing.
    if (next.get(key) === draft) next.delete(key);
  }
  useFileDrafts.setState(next, true);
}

useFileDrafts.subscribe((next, previous) => {
  if (next.size === previous.size) return;
  const before = new Set([...previous.values()].map((d) => d.session));
  const after = new Set([...next.values()].map((d) => d.session));
  for (const key of new Set([...before, ...after])) {
    if (before.has(key) === after.has(key)) continue;
    const [profileId, sessionId] = JSON.parse(key);
    if (sessionId.startsWith("group:")) continue;
    void invoke("session:draft", { profileId, sessionId, area: "files", dirty: after.has(key) }).catch(() => undefined);
  }
});

// Group browsing and a member's Files tab can each hold their own edit.
// Check the *next* scope, including moves, sharing changes and read-only access.
export async function protectSharedDrafts(data: Collaboration, change: GroupChange) {
  if (!useFileDrafts.getState().size) return [];
  const next = { groups: moveGroup(data.groups, change, "_new") };
  const discard: FileDraft[] = [];
  const currentProfile = () => useApp.getState().state?.activeProfile?.id === data.profileId;
  const drafts = useFileDrafts.getState();
  for (const draft of drafts.values()) {
    if (!draft.root.id.startsWith("shared-")) continue;
    const [profileId, scope] = JSON.parse(draft.session) as [string, string];
    if (profileId !== data.profileId) continue;
    const groupId = draft.root.id.slice("shared-".length);
    const owner = scope === "group:" + groupId;
    if (owner) {
      if (next.groups.some((g) => g.id === groupId && g.workspace)) continue;
    } else {
      const member = { id: scope, runtime: "container" as const };
      const before = sharedWorkspace(data, member),
        after = sharedWorkspace(next, member);
      if (before?.id !== groupId || before.mode !== "rw" || (after?.id === groupId && after.mode === "rw")) continue;
    }
    const label = owner ? "Group browser" : (useApp.getState().sessions.find((s) => s.id === scope)?.title ?? "Session");
    const action = await sharedDraftDialog(
      label + " · /shared/" + draft.rel + "\n\nThis change will close access to your unsaved edits. Save them before continuing or cancel to keep editing.",
    );
    if (!action || !currentProfile()) return;
    if (action === "discard") {
      discard.push(draft);
      continue;
    }
    const source = owner ? { profileId, groupId } : { sessionId: scope };
    const request = { ...source, rootId: draft.root.id, rel: draft.rel };
    try {
      if (action === "copy") {
        if (!(await invoke("files:saveAs", { ...request, draft: draft.text }))) return;
      } else await invoke("files:edit", { ...request, previous: draft.original, text: draft.text });
      discardDrafts([draft]);
    } catch (error) {
      toast("error", "Edits kept. Group unchanged.", (error as Error).message + " You can save a copy instead.");
      return;
    }
  }
  if (!currentProfile()) return;
  for (const [key, draft] of useFileDrafts.getState()) {
    if (draft.root.id.startsWith("shared-") && drafts.get(key) !== draft) {
      toast("error", "Group unchanged.", "Shared files changed during the save. Check the latest edits and try again.");
      return;
    }
  }
  return discard;
}

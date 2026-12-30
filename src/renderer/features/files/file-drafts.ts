import { create } from "zustand";
import type { FileRoot } from "@shared/types";
import { useApp } from "../../stores/app";

// Retain dirty buffers in this window only. Keep the original text for the
// conditional write even after navigating away and reading a newer version.
export type FileDraft = { session: string; root: FileRoot; rel: string; original: string; text: string };
export const useFileDrafts = create(() => new Map<string, FileDraft>());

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

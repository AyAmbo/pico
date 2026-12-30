import { useMemo } from "react";
import { createStore, useStore } from "zustand";
import type { ImageContent } from "@shared/types";
import { useApp } from "../../stores/app";
import { invoke } from "../../lib/api";

export const IMAGE_LIMIT = 10;
type Draft = { text: string; images: ImageContent[] };
const drafts = new Map<string, ReturnType<typeof createDraft>>();

// Async operations must update the original session even if its composer has
// unmounted or a new one has been mounted in its place.
function createDraft(profileId: string, sessionId: string, initial: string) {
  const store = createStore<Draft>(() => ({ text: initial, images: [] }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  store.subscribe(({ text }, prev) => {
    if (text === prev.text) return;
    clearTimeout(timer);
    // Only text is mirrored in main memory for renderer recovery.
    const save = () => void invoke("session:draft", { sessionId, profileId, text }).catch(() => undefined);
    if (text.length <= 4096) save();
    else timer = setTimeout(save, 120);
  });
  return {
    store,
    history: [] as string[],
    setText(value: string | ((current: string) => string)) {
      store.setState(({ text }) => ({ text: typeof value === "function" ? value(text) : value }));
    },
    restore(failed: Draft) {
      store.setState((current) => ({
        text: [failed.text, current.text].filter(Boolean).join("\n"),
        images: [...failed.images, ...current.images],
      }));
    },
  };
}

function getDraft(profileId: string, sessionId: string, initial = "") {
  const key = JSON.stringify([profileId, sessionId]);
  let value = drafts.get(key);
  if (!value) {
    value = createDraft(profileId, sessionId, initial);
    drafts.set(key, value);
  }
  return value;
}

export function setComposerDraft(sessionId: string, text: string) {
  getDraft(useApp.getState().state?.activeProfile?.id ?? "", sessionId).setText(text);
}

export function useComposerDraft(sessionId: string, initial?: string) {
  const profileId = useApp((s) => s.state?.activeProfile?.id ?? "");
  const draft = useMemo(() => getDraft(profileId, sessionId, initial), [profileId, sessionId, initial]);
  return { ...draft, ...useStore(draft.store) };
}

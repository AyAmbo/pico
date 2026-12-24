import type { SessionEntry } from "@shared/types";

function hiddenEntry(entry: SessionEntry): boolean {
  switch (entry.type) {
    case "custom":
      return entry.customType !== "pico.history-trim";
    case "custom_message":
      return entry.display === false;
    case "label":
    case "session_info":
    case "model_change":
    case "thinking_level_change":
    case "usage":
      return true;
    default:
      return false;
  }
}

/** Pi may advance the leaf without a turn, including inside a session_tree handler.
 * Only follow an unbroken chain of hidden records back to the saved position.
 * Never equate siblings, or cross a prompt, result, summary or visible message. */
export function samePosition(entries: SessionEntry[], saved: string | null, actual: string | null, firstNewEntry = 0): boolean {
  if (actual === saved) return saved === null || entries.some((e) => e.id === saved);
  if (actual === null) return false;
  // Parents precede children in pi's append-only log. Walking backwards also
  // bounds the work for broken or cyclic parent links in imported transcripts.
  let id: string | null = actual;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.id !== id) continue;
    if (id === saved) return true;
    // After an explicit navigation, only hooks from that navigation can
    // account for a difference. Never jump back onto an old hidden branch.
    if (i < firstNewEntry || !hiddenEntry(entry)) return false;
    id = entry.parentId;
    if (id === null) return saved === null;
  }
  return false;
}

/** Navigating to a user or custom message in pi edits it, landing on its parent. */
export function restoreTarget(entries: SessionEntry[], saved: string | null): { target: string; expected: string | null } {
  const entry =
    saved === null
      ? entries.find((e) => e.parentId === null && (e.type === "custom_message" || (e.type === "message" && e.message?.role === "user")))
      : entries.find((e) => e.id === saved);
  if (!entry) throw new Error("The saved position is missing from this transcript.");
  const toParent = entry.type === "custom_message" || (entry.type === "message" && entry.message?.role === "user");
  return { target: entry.id, expected: toParent ? (entry.parentId ?? null) : entry.id };
}

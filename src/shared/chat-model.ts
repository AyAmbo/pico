// Pure transcript → render-model logic (used by the renderer, unit-tested).
import type { ChatImageContent, ContentBlock, PiMessage, SessionEntry } from "./types";

export interface TreeIndex {
  byId: Map<string, SessionEntry>;
  children: Map<string | null, string[]>;
  order: Map<string, number>;
}

export function buildIndex(entries: SessionEntry[]): TreeIndex {
  const byId = new Map<string, SessionEntry>();
  const children = new Map<string | null, string[]>();
  const order = new Map<string, number>();
  entries.forEach((e, i) => {
    if (!e.id) return;
    byId.set(e.id, e);
    order.set(e.id, i);
  });
  for (const e of entries) {
    if (!e.id) continue;
    const parent = e.parentId && byId.has(e.parentId) ? e.parentId : null;
    const list = children.get(parent) ?? [];
    list.push(e.id);
    children.set(parent, list);
  }
  return { byId, children, order };
}

/**
 * Entries from root to leaf (inclusive). `undefined` = unknown leaf → the newest entry;
 * `null` = pi moved the leaf before the first entry (e.g. editing the very first prompt).
 */
export function activePath(index: TreeIndex, leafId: string | null | undefined, entries: SessionEntry[]): SessionEntry[] {
  if (leafId === null) return [];
  let leaf = leafId && index.byId.has(leafId) ? leafId : null;
  if (!leaf) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e?.id && isTreeEntry(e)) {
        leaf = e.id;
        break;
      }
    }
  }
  const path: SessionEntry[] = [];
  const seen = new Set<string>();
  let cur = leaf;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const e = index.byId.get(cur);
    if (!e) break;
    path.push(e);
    cur = e.parentId;
  }
  return path.reverse();
}

/** Labels and similar bookkeeping entries do not move the leaf. */
export function isTreeEntry(e: SessionEntry): boolean {
  return e.type !== "label" && e.type !== "session_info";
}

/** Deepest, most recent leaf below `id` (used when switching to a sibling branch). */
export function latestLeafUnder(index: TreeIndex, id: string): string {
  let best = id;
  let bestOrder = index.order.get(id) ?? -1;
  const stack = [id];
  const seen = new Set<string>(); // persisted parent links can form cycles
  while (stack.length) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const o = index.order.get(cur) ?? -1;
    const kids = index.children.get(cur) ?? [];
    if (kids.length === 0 && o > bestOrder) {
      best = cur;
      bestOrder = o;
    }
    stack.push(...kids);
  }
  return best;
}

export function textOf(content: string | ContentBlock[] | undefined): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .filter((c): c is { type: "text"; text: string } => c.type === "text")
    .map((c) => c.text)
    .join("\n");
}

export function imagesOf(content: string | ContentBlock[] | undefined): ChatImageContent[] {
  if (!content || typeof content === "string") return [];
  return content.filter((c): c is ChatImageContent => c.type === "image");
}

export interface Siblings {
  index: number;
  total: number;
  ids: string[];
}

export type RenderItem =
  | { kind: "user"; key: string; entry: SessionEntry; text: string; images: ChatImageContent[]; siblings: Siblings | null }
  | { kind: "assistant"; key: string; entry: SessionEntry; message: PiMessage; toolResults: Record<string, PiMessage>; siblings: Siblings | null }
  | { kind: "bash"; key: string; entry: SessionEntry; message: PiMessage }
  | { kind: "custom"; key: string; entry: SessionEntry; text: string; customType: string }
  | { kind: "compaction"; key: string; entry: SessionEntry; summary: string; tokensBefore?: number }
  | { kind: "branchSummary"; key: string; entry: SessionEntry; summary: string }
  | { kind: "marker"; key: string; entry: SessionEntry; label: string };

function siblingsOf(index: TreeIndex, entry: SessionEntry, role: string): Siblings | null {
  // Pi can repeat the hidden system prompt after an edit. Skip only these records
  // when grouping variants, keeping the real transcript tree intact for navigation.
  const system = (e?: SessionEntry) => e?.type === "message" && e.message?.role === "system";
  let parent = entry.parentId;
  // Most rows are on a linear path. No sibling search is needed unless
  // a hidden system entry might connect this turn to another branch.
  if (parent && !system(index.byId.get(parent)) && index.children.get(parent)?.length === 1) return null;
  const visited = new Set<string>();
  while (parent && system(index.byId.get(parent))) {
    if (visited.has(parent)) return null;
    visited.add(parent);
    parent = index.byId.get(parent)!.parentId;
  }
  visited.clear();
  const candidates = [...(index.children.get(parent && index.byId.has(parent) ? parent : null) ?? [])];
  const list: string[] = [];
  for (const id of candidates) {
    if (visited.has(id)) continue;
    visited.add(id);
    const e = index.byId.get(id);
    if (system(e)) for (const child of index.children.get(id) ?? []) candidates.push(child);
    else if (e?.type === "message" && e.message?.role === role) list.push(id);
  }
  if (list.length < 2) return null;
  list.sort((a, b) => index.order.get(a)! - index.order.get(b)!);
  return { index: list.indexOf(entry.id), total: list.length, ids: list };
}

export function buildRenderItems(index: TreeIndex, path: SessionEntry[]): RenderItem[] {
  const items: RenderItem[] = [];
  // Model/thinking entries written when a session starts are bookkeeping, not changes.
  let seenUser = false;
  const toolOwner = new Map<string, Extract<RenderItem, { kind: "assistant" }>>();
  for (const e of path) {
    if (e.type === "message" && e.message) {
      const m = e.message;
      switch (m.role) {
        case "user":
          seenUser = true;
          items.push({ kind: "user", key: e.id, entry: e, text: textOf(m.content), images: imagesOf(m.content), siblings: siblingsOf(index, e, "user") });
          break;
        case "assistant": {
          const item: Extract<RenderItem, { kind: "assistant" }> = {
            kind: "assistant",
            key: e.id,
            entry: e,
            message: m,
            toolResults: {},
            siblings: siblingsOf(index, e, "assistant"),
          };
          if (Array.isArray(m.content)) for (const c of m.content) if (c.type === "toolCall") toolOwner.set(c.id, item);
          items.push(item);
          break;
        }
        case "toolResult": {
          const owner = m.toolCallId ? toolOwner.get(m.toolCallId) : undefined;
          if (owner && m.toolCallId) owner.toolResults[m.toolCallId] = m;
          break;
        }
        case "bashExecution":
          items.push({ kind: "bash", key: e.id, entry: e, message: m });
          break;
        case "custom":
          if (m.display !== false) items.push({ kind: "custom", key: e.id, entry: e, text: textOf(m.content), customType: String(m.customType ?? "custom") });
          break;
        default:
          break; // system messages and unknown roles are not rendered
      }
    } else if (e.type === "custom_message") {
      if (e.display !== false) items.push({ kind: "custom", key: e.id, entry: e, text: textOf(e.content), customType: e.customType ?? "custom" });
    } else if (e.type === "compaction") {
      items.push({ kind: "compaction", key: e.id, entry: e, summary: e.summary ?? "", tokensBefore: e.tokensBefore });
    } else if (e.type === "branch_summary") {
      items.push({ kind: "branchSummary", key: e.id, entry: e, summary: e.summary ?? "" });
    } else if (e.type === "model_change" && seenUser) {
      items.push({ kind: "marker", key: e.id, entry: e, label: `Model → ${e.provider}/${e.modelId}` });
    } else if (e.type === "thinking_level_change" && seenUser) {
      items.push({ kind: "marker", key: e.id, entry: e, label: `Thinking → ${e.thinkingLevel}` });
    }
  }
  return items;
}

/** Leaf id to navigate to when editing a user message (its parent; root edits use the entry itself). */
export function editTarget(entry: SessionEntry): string {
  return entry.id;
}

/** Exact stored text of a message (for the "raw" view). */
export function rawMessageText(m: PiMessage): string {
  if (typeof m.content === "string") return m.content;
  if (!Array.isArray(m.content)) return "";
  return m.content
    .map((c) => {
      if (c.type === "text") return c.text;
      if (c.type === "thinking") return `<thinking>\n${c.thinking}\n</thinking>`;
      if (c.type === "toolCall") return `<tool_call name="${c.name}">\n${JSON.stringify(c.arguments, null, 2)}\n</tool_call>`;
      if (c.type === "image") return `[image ${c.mimeType}]`;
      return "";
    })
    .join("\n\n");
}

/** Last assistant text on the active path. */
export function lastAssistantText(path: SessionEntry[]): string | null {
  for (let i = path.length - 1; i >= 0; i--) {
    const m = path[i]?.message;
    if (m?.role === "assistant") {
      const t = textOf(m.content);
      if (t.trim()) return t;
    }
  }
  return null;
}

/** Merge newly read entries into a list (dedupe by id, keep order). */
export function mergeEntries(existing: SessionEntry[], incoming: SessionEntry[]): SessionEntry[] {
  if (!incoming.length) return existing;
  const ids = new Set(existing.map((e) => e.id));
  const add = incoming.filter((e) => e.id && !ids.has(e.id));
  return add.length ? [...existing, ...add] : existing;
}

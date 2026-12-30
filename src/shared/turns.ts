import type { RenderItem } from "./chat-model";
import type { AssistantMetric, SessionEntry } from "./types";

export type ChatDisplay = "compact" | "standard" | "detailed";

export type TurnBreaks = Record<string, { pausedMs: number; waitingMs: number }>;
export function parseBreaks(data: unknown): TurnBreaks {
  if (!data || typeof data !== "object") return {};
  const breaks: TurnBreaks = {};
  for (const [key, value] of Object.entries(data).slice(-512)) {
    if (!/^\d+$/.test(key) || !value) continue;
    const { pausedMs, waitingMs } = value;
    if (Number.isFinite(pausedMs) && Number.isFinite(waitingMs) && pausedMs >= 0 && waitingMs >= 0) breaks[key] = { pausedMs, waitingMs };
  }
  return breaks;
}
export interface TurnClock {
  startedAt: number;
  pausedMs: number;
  waitingMs: number;
  blocked?: "paused" | "waiting";
  blockedAt?: number;
  compactingAt?: number;
}

// Active time excludes suspended work and approval dialogs. Phase clocks use
// this same time base, so opening a tab never starts a fresh timer.
export function activeTime(clock: TurnClock | undefined, now: number) {
  return clock ? (clock.blockedAt ?? now) - clock.pausedMs - clock.waitingMs : now;
}
export function changeClock(
  prev: TurnClock | undefined,
  state: { active: boolean; compacting: boolean; blocked?: TurnClock["blocked"] },
  now: number,
): TurnClock | undefined {
  if (!state.active && !state.compacting) return undefined;
  if (prev && prev.blocked === state.blocked && (prev.compactingAt != null) === state.compacting) return prev;
  const next: TurnClock = prev ? { ...prev } : { startedAt: now, pausedMs: 0, waitingMs: 0 };
  if (next.blocked && next.blockedAt != null) next[next.blocked === "paused" ? "pausedMs" : "waitingMs"] += Math.max(0, now - next.blockedAt);
  next.blocked = state.blocked;
  next.blockedAt = state.blocked ? now : undefined;
  next.compactingAt = state.compacting ? (next.compactingAt ?? activeTime(next, now)) : undefined;
  return next;
}
export function elapsed(ms: number) {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return [s >= 3600 ? Math.floor(s / 3600) + "h" : "", s >= 60 ? (Math.floor(s / 60) % 60) + "m" : "", (s % 60) + "s"].filter(Boolean).join(" ");
}

export const PAGE_TURNS = 24;
export type PromptMark = { key: string; label: string; text: string; index: number };
export function promptIndex(path: SessionEntry[]) {
  const prompts: PromptMark[] = [];
  let compactedAt = 0;
  path.forEach((entry, index) => {
    if (entry.type === "compaction") compactedAt = index;
    if (entry.message?.role !== "user") return;
    const c = entry.message.content;
    const body =
      typeof c === "string" ? c : Array.isArray(c) ? c.flatMap((b) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("\n") : "";
    const text = body.trim() || "Image attachment";
    prompts.push({ key: entry.id, index, label: text.slice(0, 320), text });
  });
  const start = Math.max(compactedAt, prompts.length > PAGE_TURNS ? prompts.at(-PAGE_TURNS)!.index : 0);
  return { prompts, start };
}

export type Fold = { kind: "fold"; key: string; count: number; tools: number; files: number; ms?: number; delay?: TurnBreaks[string]; expanded: boolean };
export type TimelineRow = RenderItem | Fold;

function timestamp(entry: SessionEntry) {
  return entry.message?.timestamp ?? Date.parse(entry.timestamp);
}

/** Only fold settled work. Keep the actual answer, user turns, errors, branch
 * choices and transcript boundaries addressable by their original IDs. */
export function foldTurns(
  items: RenderItem[],
  mode: ChatDisplay,
  busy: boolean,
  expanded: Set<string>,
  metrics: Map<number, AssistantMetric>,
  breaks?: TurnBreaks,
): TimelineRow[] {
  if (mode === "detailed") return items;
  const out: TimelineRow[] = [];
  for (let i = 0; i < items.length;) {
    const first = items[i++]!;
    out.push(first);
    if (first.kind !== "user") continue;
    const from = i;
    while (i < items.length && items[i]!.kind !== "user" && items[i]!.kind !== "compaction" && items[i]!.kind !== "branchSummary") i++;
    const rows = items.slice(from, i);
    const live = busy && i === items.length;
    if (live && mode === "standard") {
      out.push(...rows);
      continue;
    }
    const last = rows.findLast((r) => r.kind === "assistant");
    let tools = 0;
    const files = new Set<string>();
    const hidden = new Set<string>();
    for (const row of rows) {
      if (row.kind !== "assistant") continue;
      const m = row.message;
      const blocks = Array.isArray(m.content) ? m.content : [];
      const calls = blocks.filter((b) => b.type === "toolCall");
      if (m.stopReason === "error" || m.stopReason === "aborted" || row.siblings || Object.values(row.toolResults).some((r) => r.isError)) continue;
      if (row === last && (live || !calls.length || m.stopReason === "stop")) continue;
      if (live && calls.some((b) => !row.toolResults[b.id])) continue;
      hidden.add(row.key);
      tools += calls.length;
      for (const call of calls) {
        const path = call.arguments?.path;
        if (typeof path === "string" && path) files.add(path);
      }
    }
    if (!hidden.size) {
      out.push(...rows);
      continue;
    }
    const key = "fold-" + first.key;
    const end = last?.kind === "assistant" ? (metrics.get(last.message.timestamp ?? 0)?.endAt ?? Date.parse(last.entry.timestamp)) : NaN;
    const delay = !live && last?.kind === "assistant" ? breaks?.[last.message.timestamp ?? 0] : undefined;
    const ms = end - timestamp(first.entry) - (delay?.waitingMs ?? 0) - (delay?.pausedMs ?? 0);
    const open = expanded.has(key);
    const fold: Fold = {
      kind: "fold",
      key,
      count: hidden.size,
      tools,
      files: files.size,
      ms: !live && Number.isFinite(ms) && ms > 0 ? ms : undefined,
      expanded: open,
      delay,
    };
    let inserted = false;
    for (const row of rows) {
      if (hidden.has(row.key)) {
        if (!inserted) {
          out.push(fold);
          inserted = true;
        }
        if (!open) continue;
      }
      out.push(row);
    }
  }
  return out;
}

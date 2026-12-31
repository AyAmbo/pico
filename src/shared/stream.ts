// Pure reducer for live streaming state built from pi RPC events.
import type { StreamBlock, StreamState } from "./ipc";

export function newStream(now: number): StreamState {
  return { content: [], startedAt: now, firstTokenAt: null, runningTools: [] };
}

interface AssistantEvent {
  type: string;
  contentIndex?: number;
  delta?: string;
  content?: string;
  id?: string;
  toolName?: string;
  path?: string;
  preview?: string;
  toolCall?: { id: string; name: string; arguments: unknown };
}

function setBlock(content: StreamBlock[], index: number, block: StreamBlock): StreamBlock[] {
  const next = content.slice();
  while (next.length < index) next.push({ type: "text", text: "" });
  next[index] = block;
  return next;
}

const MAX_BLOCKS = 512;
const MAX_BLOCK_CHARS = 4 * 1024 * 1024;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const cap = (t: string) => (t.length > MAX_BLOCK_CHARS ? t.slice(-MAX_BLOCK_CHARS) : t);

/** Apply one `assistantMessageEvent` from a `message_update` record (the source is untrusted). */
export function applyAssistantEvent(s: StreamState, ev: AssistantEvent, now: number): StreamState {
  if (!ev || typeof ev !== "object" || typeof ev.type !== "string") return s;
  const i = ev.contentIndex ?? 0;
  if (!Number.isInteger(i) || i < 0 || i >= MAX_BLOCKS || i > s.content.length + 8) return s;
  if (ev.delta != null && typeof ev.delta !== "string") return s;
  const cur = s.content[i];
  const first = s.firstTokenAt ?? (/_(start|delta)$/.test(ev.type) ? now : null);
  switch (ev.type) {
    case "text_start":
      return { ...s, firstTokenAt: first, content: setBlock(s.content, i, { type: "text", text: "" }) };
    case "text_delta":
      return {
        ...s,
        firstTokenAt: first,
        content: setBlock(s.content, i, { type: "text", text: cap((cur?.type === "text" ? cur.text : "") + (ev.delta ?? "")) }),
      };
    case "text_end":
      return { ...s, content: setBlock(s.content, i, { type: "text", text: cap(str(ev.content) ?? (cur?.type === "text" ? cur.text : "")) }) };
    case "thinking_start":
      return { ...s, firstTokenAt: first, content: setBlock(s.content, i, { type: "thinking", thinking: "" }) };
    case "thinking_delta":
      return {
        ...s,
        firstTokenAt: first,
        content: setBlock(s.content, i, { type: "thinking", thinking: cap((cur?.type === "thinking" ? cur.thinking : "") + (ev.delta ?? "")) }),
      };
    case "thinking_end":
      return { ...s, content: setBlock(s.content, i, { type: "thinking", thinking: cap(str(ev.content) ?? (cur?.type === "thinking" ? cur.thinking : "")) }) };
    case "toolcall_start":
    case "toolcall_delta": {
      if (ev.type === "toolcall_delta" && cur && (cur.type !== "toolCall" || !cur.draft)) return s;
      const prev = ev.type === "toolcall_delta" && cur?.type === "toolCall" ? cur : undefined;
      const delta = ev.delta ?? "";
      // Only a rolling preview crosses the UI boundary during generation.
      // toolcall_end replaces this draft with the authoritative arguments.
      return {
        ...s,
        firstTokenAt: first,
        content: setBlock(s.content, i, {
          type: "toolCall",
          id: str(ev.id) || prev?.id || "",
          name: str(ev.toolName) || prev?.name || "tool",
          argsText: ((prev?.argsText ?? "") + delta).slice(-2048),
          draft: {
            path: str(ev.path)?.slice(0, 1024) ?? prev?.draft?.path,
            preview: str(ev.preview)?.slice(-2048) ?? prev?.draft?.preview,
            received: (prev?.draft?.received ?? 0) + delta.length,
          },
        }),
      };
    }
    case "toolcall_end":
      if (!ev.toolCall || typeof ev.toolCall !== "object" || typeof ev.toolCall.id !== "string" || typeof ev.toolCall.name !== "string") return s;
      return {
        ...s,
        content: setBlock(s.content, i, {
          type: "toolCall",
          id: ev.toolCall.id,
          name: ev.toolCall.name,
          argsText: cap(JSON.stringify(ev.toolCall.arguments ?? {}, null, 2) ?? ""),
        }),
      };
    default:
      return s;
  }
}

export function toolPartialText(partial: unknown): string | undefined {
  const p = partial as { content?: { type: string; text?: string }[] } | undefined;
  if (!p?.content) return undefined;
  const t = p.content
    .filter((c) => c.type === "text")
    .map((c) => c.text ?? "")
    .join("");
  return t.length > 20_000 ? `…${t.slice(-20_000)}` : t;
}

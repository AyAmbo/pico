import { describe, expect, it } from "vitest";
import { activePath, buildIndex, buildRenderItems, latestLeafUnder, mergeEntries, rawMessageText } from "@shared/chat-model";
import { applyAssistantEvent, newStream } from "@shared/stream";
import type { SessionEntry } from "@shared/types";

const msg = (id: string, parentId: string | null, role: string, content: unknown, extra: Record<string, unknown> = {}): SessionEntry =>
  ({ type: "message", id, parentId, timestamp: "", message: { role, content, timestamp: Number(id.replace(/\D/g, "")) || 1, ...extra } }) as SessionEntry;

// sys -> u1 -> a1 -> u2 -> a2
//               \-> u2b -> a2b   (edited second prompt)
const entries: SessionEntry[] = [
  msg("s0", null, "system", ""),
  msg("u1", "s0", "user", "hello"),
  msg("a1", "u1", "assistant", [
    { type: "text", text: "hi" },
    { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
  ]),
  msg("t1", "a1", "toolResult", [{ type: "text", text: "file" }], { toolCallId: "c1", toolName: "bash" }),
  msg("u2", "t1", "user", "first version"),
  msg("a2", "u2", "assistant", [{ type: "text", text: "answer one" }]),
  msg("u3", "t1", "user", "second version"),
  msg("a3", "u3", "assistant", [{ type: "text", text: "answer two" }]),
];

describe("chat model", () => {
  it("follows the active branch to the leaf", () => {
    const idx = buildIndex(entries);
    expect(activePath(idx, "a2", entries).map((e) => e.id)).toEqual(["s0", "u1", "a1", "t1", "u2", "a2"]);
    expect(activePath(idx, undefined, entries).at(-1)?.id).toBe("a3");
    expect(activePath(idx, null, entries)).toEqual([]);
  });

  it("attaches tool results and reports branch siblings", () => {
    const idx = buildIndex(entries);
    const items = buildRenderItems(idx, activePath(idx, "a3", entries));
    expect(items.map((i) => i.kind)).toEqual(["user", "assistant", "user", "assistant"]);
    const a1 = items[1];
    expect(a1?.kind === "assistant" && a1.toolResults.c1?.content).toBeTruthy();
    const u3 = items[2];
    expect(u3?.kind === "user" && u3.siblings).toEqual({ index: 1, total: 2, ids: ["u2", "u3"] });
  });

  it("groups edited prompts across repeated hidden system messages without altering navigation", () => {
    const conversation = [
      ...entries.slice(0, 4),
      msg("s1", "s0", "system", "new context"),
      msg("s2", "s1", "system", "more context"),
      msg("u4", "s2", "user", "edited"),
      msg("a4", "u4", "assistant", "new answer"),
    ];
    const idx = buildIndex(conversation);
    for (const [i, id] of ["u1", "u4"].entries()) {
      const user = buildRenderItems(idx, activePath(idx, id, conversation)).at(-1);
      expect(user?.kind === "user" && user.siblings).toEqual({ index: i, total: 2, ids: ["u1", "u4"] });
    }
    expect(latestLeafUnder(idx, "u4")).toBe("a4");
    expect(activePath(idx, "a4", conversation).map((e) => e.id)).toEqual(["s0", "s1", "s2", "u4", "a4"]);
  });

  it("finds the latest leaf under a sibling", () => {
    const idx = buildIndex(entries);
    expect(latestLeafUnder(idx, "u2")).toBe("a2");
  });

  it("dedupes merged entries", () => {
    expect(mergeEntries(entries.slice(0, 2), entries.slice(1, 3)).map((e) => e.id)).toEqual(["s0", "u1", "a1"]);
  });

  it("renders raw text for thinking and tool calls", () => {
    const raw = rawMessageText({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "ok" },
      ],
    });
    expect(raw).toContain("<thinking>");
    expect(raw).toContain("ok");
  });
});

describe("stream reducer", () => {
  it("builds blocks from deltas and records first token time", () => {
    let s = newStream(100);
    s = applyAssistantEvent(s, { type: "thinking_start", contentIndex: 0 }, 150);
    s = applyAssistantEvent(s, { type: "thinking_delta", contentIndex: 0, delta: "a" }, 160);
    s = applyAssistantEvent(s, { type: "text_start", contentIndex: 1 }, 170);
    s = applyAssistantEvent(s, { type: "text_delta", contentIndex: 1, delta: "He" }, 180);
    s = applyAssistantEvent(s, { type: "text_delta", contentIndex: 1, delta: "llo" }, 190);
    s = applyAssistantEvent(s, { type: "toolcall_start", contentIndex: 2, id: "c", toolName: "bash" }, 200);
    s = applyAssistantEvent(s, { type: "toolcall_delta", contentIndex: 2, delta: '{"command"' }, 210);
    s = applyAssistantEvent(s, { type: "toolcall_end", contentIndex: 2, toolCall: { id: "c", name: "bash", arguments: { command: "ls" } } }, 220);
    expect(s.firstTokenAt).toBe(150);
    expect(s.content[1]).toEqual({ type: "text", text: "Hello" });
    expect(s.content[2]).toMatchObject({ type: "toolCall", name: "bash" });
    expect((s.content[2] as { argsText: string }).argsText).toContain('"ls"');
  });

  it("keeps late tool names and bounded previews separate for interleaved calls", () => {
    let s = applyAssistantEvent(newStream(0), { type: "toolcall_start", contentIndex: 0 }, 1);
    s = applyAssistantEvent(s, { type: "toolcall_start", contentIndex: 1, id: "b", toolName: "read" }, 2);
    const text = "line\n".repeat(900);
    s = applyAssistantEvent(s, { type: "toolcall_delta", contentIndex: 0, id: "a", toolName: "write", path: "demo.py", preview: text, delta: text }, 3);
    s = applyAssistantEvent(s, { type: "toolcall_delta", contentIndex: 1, path: "other.py", delta: '{"path":' }, 4);
    s = applyAssistantEvent(s, { type: "toolcall_delta", contentIndex: 0, id: "", toolName: "", delta: "!" }, 5);
    expect(s.content[0]).toMatchObject({
      id: "a",
      name: "write",
      argsText: (text + "!").slice(-2048),
      draft: { path: "demo.py", preview: text.slice(-2048), received: text.length + 1 },
    });
    expect(s.content[1]).toMatchObject({ id: "b", name: "read", draft: { path: "other.py", received: 8 } });
    const toolCall = { id: "a", name: "write", arguments: { path: "demo.py", content: text } };
    s = applyAssistantEvent(s, { type: "toolcall_end", contentIndex: 0, toolCall }, 6);
    expect(s.content[0]).not.toHaveProperty("draft");
    expect(s.content[0]).toMatchObject({ argsText: JSON.stringify(toolCall.arguments, null, 2) });
    expect(applyAssistantEvent(s, { type: "toolcall_delta", contentIndex: 0, delta: "late" }, 7)).toBe(s);
  });
});

describe("transcript validation", async () => {
  const { isEntry } = await import("../../src/main/sessions/transcript");
  it("rejects malformed entries from a container-writable transcript", () => {
    expect(isEntry(null)).toBe(false);
    expect(isEntry({ id: "a", type: "message", parentId: null, message: { role: "user", content: [null] } })).toBe(false);
    expect(isEntry({ id: "a", type: "message", parentId: 5 })).toBe(false);
    expect(isEntry({ id: "a", type: "message", parentId: null, message: { role: "assistant", content: [{ type: "text", text: 1 }] } })).toBe(false);
    expect(isEntry({ id: "a", type: "message", parentId: null, message: { role: "user", content: [{ type: "text", text: "hi" }], timestamp: 1 } })).toBe(true);
  });
});

describe("stream reducer bounds", () => {
  it("ignores hostile content indices", () => {
    const s0 = newStream(0);
    expect(applyAssistantEvent(s0, { type: "text_delta", contentIndex: 1e9, delta: "x" }, 1)).toBe(s0);
    expect(applyAssistantEvent(s0, { type: "text_delta", contentIndex: -1, delta: "x" }, 1)).toBe(s0);
    expect(applyAssistantEvent(s0, { type: "text_delta", contentIndex: 0, delta: 5 as never }, 1)).toBe(s0);
  });
});

describe("tree cycles", () => {
  it("latestLeafUnder terminates on parent cycles", () => {
    const cyc: SessionEntry[] = [msg("x1", "x2", "user", "a"), msg("x2", "x1", "assistant", [])];
    const idx = buildIndex(cyc);
    expect(typeof latestLeafUnder(idx, "x1")).toBe("string");
    expect(activePath(idx, "x1", cyc).length).toBeLessThanOrEqual(2);
  });
});

describe("extension UI requests from the container", async () => {
  const { sanitizeUiRequest, sanitizeWidgetLines } = await import("@shared/ui-request");
  it("rejects malformed dialogs and normalizes fields", () => {
    expect(sanitizeUiRequest({ id: 5, method: "select", title: "x", options: [] })).toBeNull();
    expect(sanitizeUiRequest({ id: "a", method: "select", title: { evil: 1 }, options: "nope" })).toBeNull();
    expect(sanitizeUiRequest({ id: "a", method: "select", title: { evil: 1 }, options: ["ok", 3] })).toEqual({
      id: "a",
      method: "select",
      title: "",
      options: ["ok"],
      timeout: undefined,
      message: undefined,
    });
    expect(sanitizeUiRequest({ id: "b", method: "confirm", title: "Sure?", timeout: -1 })).toMatchObject({
      method: "confirm",
      title: "Sure?",
      timeout: undefined,
    });
    expect(sanitizeUiRequest({ id: "c", method: "custom" })).toBeNull();
    expect(sanitizeWidgetLines(["a", 1])).toEqual(["a", ""]);
    expect(sanitizeWidgetLines("x")).toBeNull();
  });
});

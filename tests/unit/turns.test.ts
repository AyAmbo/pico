import { describe, it, expect } from "vitest";
import { activeTime, changeClock, elapsed, foldTurns, promptIndex, parseBreaks, PAGE_TURNS } from "@shared/turns";
import { buildIndex, buildRenderItems } from "@shared/chat-model";
import type { PiMessage, SessionEntry } from "@shared/types";

function entry(i: number, message: PiMessage): SessionEntry {
  return {
    id: "m" + i,
    parentId: i ? "m" + (i - 1) : null,
    timestamp: new Date(i * 1000).toISOString(),
    type: "message",
    message: { ...message, timestamp: i * 1000 },
  };
}
const history = [
  entry(1, { role: "user", content: "Review" }),
  entry(2, {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Plan" },
      { type: "toolCall", id: "t", name: "read", arguments: { path: "app.ts" } },
    ],
  }),
  entry(3, { role: "toolResult", toolCallId: "t", content: "code" }),
  entry(4, { role: "assistant", content: "Reviewed", stopReason: "stop" }),
];
const items = buildRenderItems(buildIndex(history), history);

describe("chat timeline", () => {
  it("hides settled work and keeps the final answer and original keys", () => {
    const normal = foldTurns(items, "standard", false, new Set(), new Map(), { 4000: { pausedMs: 500, waitingMs: 250 } });
    expect(normal.map((x) => x.key)).toEqual(["m1", "fold-m1", "m4"]);
    expect(normal[1]).toMatchObject({ tools: 1, files: 1, ms: 2250, expanded: false });
    expect(foldTurns(items, "standard", false, new Set(["fold-m1"]), new Map()).filter((x) => x.kind !== "fold")).toEqual(items);
    expect(foldTurns(items, "detailed", false, new Set(), new Map())).toBe(items);
    expect(foldTurns(items, "standard", true, new Set(), new Map())).toEqual(items);
    expect(foldTurns(items, "compact", true, new Set(), new Map()).map((x) => x.kind)).toEqual(["user", "fold", "assistant"]);
  });
  it("does not conceal errors or branch choices", () => {
    const bad = structuredClone(items);
    const request = bad[1];
    if (request?.kind !== "assistant") throw Error("Expected an assistant message");
    request.toolResults.t!.isError = true;
    expect(foldTurns(bad, "compact", false, new Set(), new Map())).toEqual(bad);
    request.toolResults.t!.isError = false;
    request.siblings = { ids: ["m2", "other"], index: 0, total: 2 };
    expect(foldTurns(bad, "standard", false, new Set(), new Map())).toEqual(bad);
  });
  it("indexes all prompts but starts after compaction or at the last page", () => {
    const path = Array.from({ length: PAGE_TURNS + 5 }, (_, i) => entry(i, { role: "user", content: "Question " + i }));
    expect(promptIndex(path).start).toBe(5);
    path.splice(10, 0, { id: "c", parentId: "m9", type: "compaction", timestamp: "" });
    const { prompts, start } = promptIndex(path);
    expect(start).toBe(10);
    expect(prompts[0]?.label).toBe("Question 0");
    expect(prompts.at(-1)?.index).toBe(path.length - 1);
  });
  it("keeps the complete prompt for search across text blocks", () => {
    const { prompts } = promptIndex([
      entry(1, {
        role: "user",
        content: [
          { type: "text", text: "x".repeat(450) },
          { type: "text", text: "Neptune" },
        ],
      }),
    ]);
    expect(prompts[0]?.label).toHaveLength(320);
    expect(prompts[0]?.text).toContain("Neptune");
  });
  it("keeps phase timers on the active clock through approvals, pauses and compaction", () => {
    const working = { active: true, compacting: false };
    let now = changeClock(undefined, working, 1000)!;
    now = changeClock(now, { ...working, blocked: "waiting" }, 3000)!;
    expect(activeTime(now, 5000)).toBe(3000);
    now = changeClock(now, { ...working, blocked: "paused" }, 6000)!;
    now = changeClock(now, { ...working, compacting: true }, 8000)!;
    expect(now).toMatchObject({ pausedMs: 2000, waitingMs: 3000, compactingAt: 3000 });
    expect(activeTime(now, 9000) - now.startedAt).toBe(3000);
    expect(changeClock(now, { active: false, compacting: false }, 10000)).toBeUndefined();
    expect(elapsed(3661000)).toBe("1h 1m 1s");
    expect(parseBreaks({ "10": now, "11": { pausedMs: -1, waitingMs: 200 } })).toEqual({ "10": { pausedMs: 2000, waitingMs: 3000 } });
  });
});

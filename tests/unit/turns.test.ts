import { describe, it, expect } from "vitest";
import { activeTime, changeClock, elapsed, foldTurns, promptIndex, parseBreaks, PAGE_TURNS, thoughtKey, toolKey, turnStartKey } from "@shared/turns";
import { buildIndex, buildRenderItems } from "@shared/chat-model";
import { reportedEdits } from "@shared/review";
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
  it("only keeps a group open for its own open details or an explicit expansion", () => {
    const show = (...keys: string[]) => foldTurns(items, "compact", true, new Set(keys), new Map());
    const thought = thoughtKey(2000, 0);
    const tool = toolKey(2000, "t");
    expect(show(thought, tool)[1]).toMatchObject({ expanded: true, openDetails: [thought, tool] });
    expect(show(tool)[1]).toMatchObject({ expanded: true, openDetails: [tool] });
    expect(show()[1]).toMatchObject({ expanded: false });
    expect(show("fold-m1")[1]).toMatchObject({ expanded: true, openDetails: [] });
    expect(show(thoughtKey(4000, 0), toolKey(4000, "other"))[1]).toMatchObject({ expanded: false });
  });
  it("only opens the selected turn if the provider reuses a tool-call ID", () => {
    const both = [...history, ...history.map((e, i) => entry(i + 5, e.message!))];
    const all = buildRenderItems(buildIndex(both), both);
    const folded = foldTurns(all, "standard", false, new Set([toolKey(2000, "t")]), new Map());
    expect(folded.filter((r) => r.kind === "fold").map((r) => r.expanded)).toEqual([true, false]);
  });
  it("keeps an interrupted tool call visible when its result is missing", () => {
    const partial = history.slice(0, 2);
    const missing = buildRenderItems(buildIndex(partial), partial);
    expect(foldTurns(missing, "compact", false, new Set(), new Map()).map((r) => r.key)).toEqual(["m1", "m2"]);
  });
  it.each(["compaction", "branch_summary"])("folds a continuation after a %s even without the original prompt", (type) => {
    const marker = { ...entry(5, { role: "system" }), type, summary: "Previous work" };
    const path = [marker, ...history.slice(1).map((e, i) => entry(i + 6, e.message!))];
    for (const before of [[], history.slice(0, 3), history]) {
      const whole = [...before, ...path];
      const all = buildRenderItems(buildIndex(whole), whole);
      expect(turnStartKey(all, "m6")).toBe("m5");
      expect(turnStartKey(all, "fold-m5")).toBe("m5");
      expect(turnStartKey(all, "missing")).toBeUndefined();
      const folded = (busy: boolean, mode: "standard" | "compact") => foldTurns(all, mode, busy, new Set(), new Map()).map((r) => r.key);
      expect(folded(false, "standard").slice(-3)).toEqual(["m5", "fold-m5", "m8"]);
      expect(folded(true, "compact").slice(-3)).toEqual(["m5", "fold-m5", "m8"]);
      expect(folded(true, "standard").slice(-3)).toEqual(["m5", "m6", "m8"]);
      const open = foldTurns(all, "standard", false, new Set(["fold-m5"]), new Map());
      expect(open.slice(-4).map((r) => r.key)).toEqual(["m5", "fold-m5", "m6", "m8"]);
      if (before.length) expect(open[1]).toMatchObject({ key: "fold-m1", expanded: false });
    }
  });
  it("keeps answers and edits with their own turn when another agent starts a follow-up", () => {
    const before = structuredClone(history);
    before[1] = entry(2, { role: "assistant", content: [{ type: "toolCall", id: "t", name: "edit", arguments: { path: "one.ts" } }] });
    const custom = { type: "custom_message", id: "m5", parentId: "m4", timestamp: before[3]!.timestamp, customType: "pico · Reviewer", content: "Try it" };
    const next = [custom, ...history.slice(1).map((e, i) => entry(i + 6, e.message!))];
    const complete = [...before, ...next];
    const all = buildRenderItems(buildIndex(complete), complete);
    expect(turnStartKey(all, "m2")).toBe("m1");
    expect(turnStartKey(all, "m6")).toBe("m5");
    expect(reportedEdits(all)).toEqual(new Map([["m4", new Set(["one.ts"])]]));
    for (const mode of ["standard", "compact"] as const) {
      expect(foldTurns(all, mode, false, new Set(), new Map()).map((r) => r.key)).toEqual(["m1", "fold-m1", "m4", "m5", "fold-m5", "m8"]);
      expect(foldTurns(all.slice(3), mode, false, new Set(), new Map()).map((r) => r.key)).toEqual(["m5", "fold-m5", "m8"]);
    }
    expect(promptIndex(complete).prompts.map((p) => p.key)).toEqual(["m1"]);
  });
  it("keeps agent steering and extension notices inside a live turn", () => {
    for (const message of [{ customType: "pico · Reviewer", details: { picoSteer: "delivery" } }, { customType: "extension status" }]) {
      const custom = { ...entry(4, { role: "system" }), type: "custom_message", ...message, content: "Note" };
      const path = [...history.slice(0, 3), custom, entry(5, history[3]!.message!)];
      const all = buildRenderItems(buildIndex(path), path);
      expect(foldTurns(all, "standard", true, new Set(), new Map())).toEqual(all);
      expect(foldTurns(all, "compact", true, new Set(), new Map()).map((r) => r.key)).toEqual(["m1", "fold-m1", "m4", "m5"]);
    }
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

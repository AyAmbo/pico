import { describe, expect, it } from "vitest";
import type { SessionEntry } from "@shared/types";
import { restoreTarget, samePosition } from "../../src/main/sessions/branch-restore";

const entry = (id: string, parentId: string | null, type: string, extra: Partial<SessionEntry> = {}): SessionEntry => ({
  id,
  parentId,
  type,
  timestamp: "",
  ...extra,
});
const message = (id: string, parentId: string | null, role: string) => entry(id, parentId, "message", { message: { role, content: "", timestamp: 0 } });
const branch = [
  message("u", null, "user"),
  message("a", "u", "assistant"),
  entry("state", "a", "custom", { customType: "pi-permanent-context/state-v1" }),
  entry("memory", "state", "custom_message", { customType: "pi-permanent-context/memory-v1", display: false }),
];

describe("pi branch restoration", () => {
  it("recognizes the saved message after a silent slash command and a subsequent handoff", () => {
    expect(samePosition(branch, "a", "memory")).toBe(true);
    expect(samePosition(branch, "memory", "memory")).toBe(true);
    expect(samePosition(branch, "state", "memory")).toBe(true);
    expect(samePosition([...branch, entry("label", "memory", "label"), entry("name", "label", "session_info")], "a", "name")).toBe(true);
  });

  it("accepts state appended by prior failed restores without treating sibling states as interchangeable", () => {
    const retried = [...branch, entry("off1", "a", "custom"), entry("off2", "a", "custom")];
    expect(samePosition(retried, "a", "off2")).toBe(true);
    expect(samePosition(retried, "off1", "off2")).toBe(false);
    expect(samePosition(retried, "memory", "off2")).toBe(false);
    expect(samePosition(retried, "memory", "a")).toBe(false);
  });

  it("only accepts new hook entries as evidence after an explicit switch", () => {
    const updated = [...branch, entry("landed", "a", "custom"), entry("settings", "landed", "thinking_level_change")];
    expect(samePosition(updated, "a", "a", branch.length)).toBe(true);
    expect(samePosition(updated, "a", "memory", branch.length)).toBe(false);
    expect(samePosition(updated, "a", "settings", branch.length)).toBe(true);
    expect(samePosition([...updated, entry("old-branch", "memory", "custom")], "a", "old-branch", branch.length)).toBe(false);
  });

  it("matches the parent for user and custom-message targets, including the root", () => {
    expect(restoreTarget(branch, "a")).toEqual({ target: "a", expected: "a" });
    expect(restoreTarget(branch, "memory")).toEqual({ target: "memory", expected: "state" });
    expect(restoreTarget(branch, "u")).toEqual({ target: "u", expected: null });
    expect(restoreTarget(branch, null)).toEqual({ target: "u", expected: null });
    expect(samePosition([entry("setup", null, "custom")], null, "setup")).toBe(true);
    expect(samePosition(branch, null, null)).toBe(true);
    expect(samePosition(branch, "a", null)).toBe(false);
    expect(samePosition(branch, null, "memory")).toBe(false);
  });

  it("requires a real switch across conversation and branch boundaries", () => {
    for (const boundary of [
      ...["user", "assistant", "toolResult", "bashExecution"].map((role) => message("b", "a", role)),
      ...["compaction", "branch_summary", "custom_message", "unknown"].map((type) => entry("b", "a", type)),
      entry("b", "a", "custom_message", { display: true }),
      entry("b", "a", "custom", { customType: "pico.history-trim" }),
      entry("b", "u", "custom"),
    ]) {
      expect(samePosition([...branch, boundary, entry("after", "b", "custom")], "a", "after")).toBe(false);
    }
  });

  it("fails closed on missing entries, disconnected links and cycles", () => {
    const damaged = [...branch, entry("loop", "loop", "custom"), entry("orphan", "missing", "custom")];
    expect(samePosition(damaged, "a", "loop")).toBe(false);
    expect(samePosition(damaged, "missing", "orphan")).toBe(false);
    expect(samePosition(damaged, "missing", "missing")).toBe(false);
    expect(samePosition(damaged, null, "absent")).toBe(false);
    expect(() => restoreTarget(damaged, "missing")).toThrow(/missing/);
    expect(() => restoreTarget([entry("x", null, "model_change")], null)).toThrow(/missing/);
  });
});

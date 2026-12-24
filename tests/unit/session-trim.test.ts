import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activePath, buildIndex } from "@shared/chat-model";
import { trimTranscript } from "../../src/main/sessions/transcript";

function withTranscript(test: (file: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "pico-trim-"));
  const file = join(dir, "test.jsonl");
  const user = { id: "prompt", parentId: null, type: "message", message: { role: "user", content: "Try a tool" } };
  const rows = [
    { type: "session", id: "session", version: 3 },
    user,
    { ...user, id: "answer", parentId: "prompt", message: { role: "assistant", content: "Calling the tool" } },
    { ...user, id: "tool", parentId: "answer", message: { role: "toolResult", content: "Result" } },
    { id: "compact", parentId: "tool", type: "compaction", summary: "Tool summary" },
    { ...user, id: "sibling", parentId: "prompt", message: { role: "assistant", content: "Alternate answer" } },
    { id: "label", parentId: "sibling", type: "label", targetId: "answer" },
  ];
  try {
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n"));
    test(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("in-place transcript trimming", () => {
  it("removes the selected answer, tool result and compaction while preserving a sibling branch", () => {
    withTranscript((file) => {
      const result = trimTranscript(file, "compact", "answer");
      const entries = result.records.slice(1);
      expect(entries.map((r) => r.id)).toEqual(["prompt", "sibling", result.leafId]);
      expect(activePath(buildIndex(entries), result.leafId, entries).map((r) => r.id)).toEqual(["prompt", result.leafId]);
    });
  });

  it("can rewind to an empty transcript and rejects a target on an inactive branch", () => {
    withTranscript((file) => {
      expect(() => trimTranscript(file, "compact", "sibling")).toThrow("active branch");
      const result = trimTranscript(file, "compact", "prompt");
      expect(result.records).toHaveLength(1);
      expect(result.leafId).toBeNull();
    });
  });
});

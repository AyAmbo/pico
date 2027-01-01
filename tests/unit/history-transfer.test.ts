import { expect, it } from "vitest";
import { packHistory, unpackHistory } from "@shared/history-transfer";
import type { SessionEntry } from "@shared/types";
import { buildIndex, activePath } from "@shared/chat-model";

it("keeps live events small and round-trips complete branches, thoughts and image references in bulk", () => {
  const rows: SessionEntry[] = Array.from({ length: 1025 }, (_, i) => ({
    type: "message",
    id: "e" + i,
    parentId: i ? "e" + (i - 1) : null,
    timestamp: "2026-01-02T03:04:05.000Z",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: "📷\n" + i },
        { type: "thinking", thinking: "Earlier thought" },
        { type: "image", mimeType: "image/png", ref: "ref" + i },
      ],
    },
  }));
  rows.at(-1)!.parentId = "e2";
  const one = rows.slice(-1);
  expect(packHistory(one)).toBe(one);
  const batch = packHistory(rows);
  expect(typeof batch).toBe("string");
  const decoded = unpackHistory(batch);
  expect(decoded).toEqual(rows);
  expect(activePath(buildIndex(decoded), undefined, decoded).map((e) => e.id)).toEqual(["e0", "e1", "e2", "e1024"]);
});

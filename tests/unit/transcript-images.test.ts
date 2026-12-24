import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { imagesOf, textOf } from "@shared/chat-model";
import type { SessionEntry } from "@shared/types";
import { readTranscript, TranscriptTail } from "../../src/main/sessions/transcript";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pico-tail-"));
  const file = join(dir, "chat.jsonl");
  const entries: SessionEntry[] = [];
  const tail = new TranscriptTail(file, (batch, reset) => {
    if (reset) entries.length = 0;
    entries.push(...batch);
  });
  onTestFinished(() => {
    tail.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const ref = (row: number, index = 0) => {
    const entry = entries[row]!;
    const block = imagesOf(entry.message?.content ?? entry.content)[index];
    if (!block || !("ref" in block)) throw new Error("Missing image reference");
    return block.ref;
  };
  return { file, tail, entries, ref };
}

const image = (data: string) => ({ type: "image", mimeType: "image/png", data });
const content = [{ type: "text", text: "Grüße 📷" }, image("YWJjZA==")];
const user = { type: "message", id: "p", parentId: null, message: { role: "user", content } };

describe("transcript images", () => {
  it("indexes complete records by byte offset and leaves the original attachment and tool details on disk", () => {
    const { file, tail, entries, ref } = fixture();
    const large = image("abcD".repeat(300_000));
    const result = { type: "message", id: "r", parentId: "p", message: { role: "toolResult", content: [...content, large], details: { screenshot: large } } };
    const custom = { type: "custom_message", id: "ext", parentId: "r", content };
    const source = Buffer.from([{ type: "session", id: "s" }, user, result, custom].map((row) => JSON.stringify(row) + "\r\n").join(""));
    const split = source.indexOf("📷") + 2;
    writeFileSync(file, source.subarray(0, split));
    tail.check();
    expect(entries).toHaveLength(0);
    appendFileSync(file, source.subarray(split, -1));
    tail.check();
    expect(entries).toHaveLength(2);
    appendFileSync(file, "\n");
    tail.check();
    expect(entries).toHaveLength(3);
    expect(JSON.stringify(entries).length).toBeLessThan(1500);
    expect(textOf(entries[0]?.message?.content)).toBe("Grüße 📷");
    expect(tail.image(ref(0))).toEqual(content[1]);
    expect(tail.image(ref(1))).toEqual(content[1]);
    expect(tail.image(ref(1, 1))?.data === large.data).toBe(true);
    expect(tail.image(ref(2))).toEqual(content[1]);
    expect(readFileSync(file).equals(source)).toBe(true);
    expect(readTranscript(file).entries[1]?.message?.details).toEqual(result.message.details);
  });

  it("rejects foreign, truncated, replaced and disposed references, including symlinks", () => {
    const { file, tail, entries, ref } = fixture();
    const line = JSON.stringify(user) + "\n";
    writeFileSync(file, line);
    tail.check();
    const first = ref(0);
    const other = fixture();
    writeFileSync(other.file, line);
    other.tail.check();
    expect(other.tail.image(first)).toBeNull();
    expect(tail.image("../../other")).toBeNull();
    truncateSync(file);
    tail.check();
    expect(entries).toHaveLength(0);
    appendFileSync(file, line);
    tail.check();
    expect(tail.image(first)).toBeNull();
    const second = ref(0);
    renameSync(file, file + ".old");
    writeFileSync(file, line);
    expect(tail.image(second)).toBeNull();
    tail.check();
    const third = ref(0);
    expect(tail.image(third)).toEqual(content[1]);
    renameSync(file, file + ".new");
    symlinkSync(file + ".new", file);
    expect(tail.image(third)).toBeNull();
    renameSync(file + ".new", file);
    expect(tail.image(third)).toEqual(content[1]);
    tail.dispose();
    expect(tail.image(third)).toBeNull();
  });

  it("skips invalid lines and ignores references injected by the transcript", () => {
    const { file, tail, entries, ref } = fixture();
    const invalid = { ...user, message: { role: "user", content: [{ type: "image", ref: "forged", mimeType: "image/png" }] } };
    writeFileSync(file, ["{", "", JSON.stringify(invalid), JSON.stringify(user), ""].join("\n"));
    tail.check();
    expect(entries).toHaveLength(1);
    expect(tail.image("forged")).toBeNull();
    expect(tail.image(ref(0))).toEqual(content[1]);
  });

  it("yields between batches and resumes at a complete record after an oversized line", async () => {
    const { file, tail, entries, ref } = fixture();
    writeFileSync(file, "");
    truncateSync(file, 64 * 1024 * 1024 + 8);
    appendFileSync(file, JSON.stringify(user) + "\n" + JSON.stringify(user) + "\n");
    tail.check();
    expect(tail.catchingUp).toBe(true);
    expect(entries).toHaveLength(0);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(tail.catchingUp).toBe(false);
    expect(entries).toHaveLength(1);
    expect(tail.image(ref(0))).toEqual(content[1]);
  });
});

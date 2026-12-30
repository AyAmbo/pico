import { randomUUID } from "node:crypto";
import { activePath, buildIndex, mergeEntries } from "@shared/chat-model";
import { read, closeSync, fstatSync, lstatSync, readdirSync, readSync, watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import type { ImageContent, SessionEntry, SessionMeta } from "@shared/types";
import { JsonlDecoder, parseJsonl } from "../core/jsonl";
import { openNoFollow, readCompleteFile, readTextNoFollow } from "../core/safe-fs";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const optStr = (v: unknown) => v == null || typeof v === "string";

function validBlock(b: unknown): boolean {
  if (!isObj(b) || typeof b.type !== "string") return false;
  switch (b.type) {
    case "text":
      return typeof b.text === "string";
    case "thinking":
      return typeof b.thinking === "string";
    case "toolCall":
      return typeof b.id === "string" && typeof b.name === "string" && (b.arguments == null || isObj(b.arguments));
    case "image":
      return typeof b.data === "string" && typeof b.mimeType === "string";
    default:
      return true; // unknown block types are ignored by the renderer
  }
}

const validContent = (c: unknown) => c == null || typeof c === "string" || (Array.isArray(c) && c.every(validBlock));

/** Transcript records come from a container-writable file: accept only well-formed entries. */
export function isEntry(r: unknown): r is SessionEntry {
  if (!isObj(r)) return false;
  if (typeof r.id !== "string" || typeof r.type !== "string" || r.type === "session") return false;
  if (!optStr(r.parentId) || !optStr(r.summary) || !optStr(r.name) || !optStr(r.customType)) return false;
  if (!validContent(r.content)) return false;
  if (r.message != null) {
    const m = r.message;
    if (!isObj(m) || typeof m.role !== "string" || !validContent(m.content)) return false;
    if (!optStr(m.model) || !optStr(m.provider) || !optStr(m.toolCallId) || !optStr(m.stopReason) || !optStr(m.errorMessage)) return false;
    if (m.timestamp != null && typeof m.timestamp !== "number") return false;
    if (m.usage != null && !isObj(m.usage)) return false;
  }
  return true;
}

interface ImageLocation {
  offset: number;
  length: number;
  entryId: string;
  index: number;
  inMessage: boolean;
}

/** Transcript files in a session's pi dir, newest first. */
export function listTranscripts(piDir: string): string[] {
  try {
    return readdirSync(piDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => ({ f, st: lstatSync(join(piDir, f)) }))
      .filter((x) => x.st.isFile())
      .map((x) => ({ f: x.f, m: x.st.mtimeMs }))
      .sort((a, b) => b.m - a.m)
      .map((x) => x.f);
  } catch {
    return [];
  }
}

export interface TranscriptHeader {
  type: "session";
  id: string;
  cwd?: string;
  parentSession?: string;
  timestamp?: string;
}

export function readTranscript(file: string): { header: TranscriptHeader | null; entries: SessionEntry[] } {
  const text = readTextNoFollow(file, 512 * 1024 * 1024);
  if (text == null) return { header: null, entries: [] };
  const { records } = parseJsonl<Record<string, unknown>>(`${text}\n`);
  let header: TranscriptHeader | null = null;
  const entries: SessionEntry[] = [];
  for (const r of records) {
    if (r && typeof r === "object" && r.type === "session") header = r as unknown as TranscriptHeader;
    else if (isEntry(r)) entries.push(r);
  }
  return { header, entries };
}

/** Mutating operations must reject truncated or malformed history, including a partial final line. */
export function completeTranscript(file: string) {
  const data = readCompleteFile(file, 512 * 1024 * 1024);
  const [header, ...entries] = data
    .toString("utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => {
      if (line.length > JsonlDecoder.MAX_RECORD) throw new Error("The transcript contains a record larger than pico can display.");
      try {
        return JSON.parse(line) as SessionEntry;
      } catch {
        throw new Error("The transcript contains incomplete or invalid JSON. Check the original file and try again.");
      }
    });
  if (header?.type !== "session" || !entries.every(isEntry)) throw new Error("The transcript contains invalid entries.");
  return { data, header, entries };
}

/** Remove an entry and its descendants while keeping independent branches in the same file. */
export function trimTranscript(file: string, leaf: string | null | undefined, target: string) {
  const { header, entries } = completeTranscript(file);
  const index = buildIndex(entries);
  const entry = activePath(index, leaf, entries).find((candidate) => candidate.id === target);
  if (!entry || entry.type !== "message" || !["user", "assistant"].includes(entry.message?.role ?? "")) {
    throw new Error("The message is no longer on the active branch.");
  }
  const removed = new Set<string>();
  const frontier = [entry.id];
  for (const id of frontier) {
    if (removed.has(id)) continue;
    removed.add(id);
    for (const child of index.children.get(id) ?? []) frontier.push(child);
  }
  // Other branches can hold labels and summaries of a deleted branch. Remove those references and reparent their children.
  const references = new Map(
    entries
      .filter((row) => {
        const source = row.type === "label" ? row.targetId : row.type === "branch_summary" ? row.fromId : undefined;
        return source && removed.has(source);
      })
      .map((row) => [row.id, row.parentId]),
  );
  const withoutReferences = (parent: string | null) => {
    const seen = new Set<string>();
    while (parent && references.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      parent = references.get(parent) ?? null;
    }
    return parent;
  };
  const kept = entries
    .filter((row) => !removed.has(row.id) && !references.has(row.id))
    .map((row) => ({ ...row, parentId: withoutReferences(row.parentId ?? null) }));
  let leafId = withoutReferences(entry.parentId ?? null);
  if ((kept.at(-1)?.id ?? null) !== leafId) {
    // Pi resumes on the last entry. A metadata-only entry selects the rewind point even when other branches remain.
    const marker = { type: "custom", customType: "pico.history-trim", id: randomUUID(), parentId: leafId, timestamp: new Date().toISOString() };
    kept.push(marker);
    leafId = marker.id;
  }
  return { leafId, records: [header, ...kept] };
}

/** Opening a transcript may restore its preview, but only live activity can move or rename a session. */
export function transcriptMetadata(meta: SessionMeta, entries: SessionEntry[], replay: boolean): SessionMeta {
  for (const e of entries) {
    // Only a name set now (TUI /name) renames the session; replaying the transcript on open must
    // not undo a rename made in pico while pi was stopped.
    if (!replay && e.type === "session_info" && typeof e.name === "string" && e.name) {
      meta = { ...meta, title: e.name.slice(0, 500), titleIsAuto: false };
    }
    if (e.message?.role === "assistant" && typeof e.message.model === "string") meta = { ...meta, model: e.message.model };
    if (e.message?.role === "user") {
      const c = e.message.content;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => (b.type === "text" ? b.text : "")).join(" ") : "";
      if (text) meta = { ...meta, lastPreview: text.slice(0, 140) };
    }
  }
  return replay ? meta : { ...meta, updatedAt: new Date().toISOString() };
}

/**
 * Incrementally tails a transcript JSONL file. fs.watch is only a hint; every
 * check compares size/inode and re-reads from scratch on truncation/replacement.
 */
export class TranscriptTail {
  private offset = 0;
  private lineStart = 0;
  private partial: Buffer[] = [];
  private readonly images = new Map<string, ImageLocation>();
  private ino = 0;
  private replayUntil = 0;
  private watcher: FSWatcher | null = null;
  private poll: NodeJS.Timeout | null = null;
  private continuation?: NodeJS.Immediate;
  private disposed = false;

  constructor(
    private readonly file: string,
    private readonly onEntries: (entries: SessionEntry[], reset: boolean, replay: boolean) => void,
  ) {}

  start(pollMs = 1000): void {
    this.check();
    if (this.disposed || this.poll) return;
    try {
      this.watcher = watch(this.file, () => this.check());
    } catch {
      this.watcher = null; // file may not exist yet; polling covers it
    }
    this.poll = setInterval(() => this.check(), pollMs);
  }

  get catchingUp(): boolean {
    return !!this.continuation;
  }

  check(): void {
    if (this.disposed) return;
    clearImmediate(this.continuation);
    this.continuation = undefined;
    try {
      this.checkUnsafe();
    } catch (err) {
      // Filesystem races or hostile content in a container-writable file must not crash main.
      console.error("transcript check failed", err);
    }
  }

  private checkUnsafe(): void {
    // Opened without following symlinks: the file lives in a container-writable folder.
    const fd = openNoFollow(this.file);
    if (fd == null) return;
    try {
      const st = fstatSync(fd);
      let reset = false;
      if (st.ino !== this.ino || st.size < this.offset) {
        reset = this.ino !== 0 || this.offset > 0;
        this.ino = st.ino;
        this.replayUntil = st.size;
        this.offset = 0;
        this.lineStart = 0;
        this.partial = [];
        this.images.clear();
      }
      if (st.size === this.offset) {
        if (reset) this.onEntries([], true, true);
        return;
      }
      // Index complete lines by byte offset. Splitting on LF before decoding
      // handles partial UTF-8 characters and avoids retaining a giant JSONL string.
      const entries: SessionEntry[] = [];
      // Yield to IPC and the active drivers between batches of a large history.
      const replay = this.offset < this.replayUntil;
      const limit = Math.min(replay ? this.replayUntil : st.size, st.size, this.offset + 64 * 1024 * 1024);
      const buf = Buffer.allocUnsafe(Math.min(1024 * 1024, limit - this.offset));
      while (this.offset < limit) {
        const n = readSync(fd, buf, 0, Math.min(buf.length, limit - this.offset), this.offset);
        if (!n) break;
        const chunk = buf.subarray(0, n);
        let start = 0;
        while (start < n) {
          const nl = chunk.indexOf(10, start);
          const end = nl < 0 ? n : nl;
          const length = this.offset + end - this.lineStart;
          if (length <= JsonlDecoder.MAX_RECORD) {
            const piece = chunk.subarray(start, end);
            if (nl < 0) this.partial.push(Buffer.from(piece));
            else {
              const line = this.partial.length ? Buffer.concat([...this.partial, piece], length) : piece;
              const entry = this.parseLine(line);
              if (entry) entries.push(entry);
            }
          } else this.partial = []; // skip the entire oversized line, including its suffix
          if (nl < 0) break;
          this.partial = [];
          start = nl + 1;
          this.lineStart = this.offset + start;
        }
        this.offset += n;
      }
      if (this.offset === limit && limit < st.size) this.continuation = setImmediate(() => this.check());
      if (entries.length || reset) {
        try {
          this.onEntries(entries, reset, replay);
        } catch (err) {
          // A malformed transcript must never take down the main process.
          console.error("transcript handler failed", err);
        }
      }
    } finally {
      closeSync(fd);
    }
  }

  private parseLine(line: Buffer): SessionEntry | null {
    let entry: unknown;
    try {
      entry = JSON.parse(line.toString("utf8"));
    } catch {
      return null;
    }
    if (!isEntry(entry)) return null;
    // Pi tool details can duplicate the screenshot. Only content is rendered.
    let stripped = false;
    if (entry.message?.role === "toolResult" && entry.message.details !== undefined) {
      delete entry.message.details;
      stripped = true;
    }
    for (const inMessage of [true, false]) {
      const blocks = inMessage ? entry.message?.content : entry.content;
      if (!Array.isArray(blocks)) continue;
      for (const [index, block] of blocks.entries()) {
        if (block.type !== "image") continue;
        const ref = randomUUID();
        this.images.set(ref, { offset: this.lineStart, length: line.length, entryId: entry.id, index, inMessage });
        blocks[index] = { type: "image", mimeType: block.mimeType, ref };
        stripped = true;
      }
    }
    // V8 can keep the source line alive through a short substring such as an ID.
    return stripped ? structuredClone(entry) : entry;
  }

  /** Never accept a renderer-supplied path or offset. Revalidate the indexed
   * record because pi can replace a transcript while the window has it open. */
  image(ref: string): ImageContent | null {
    const loc = this.images.get(ref);
    if (!loc || this.disposed) return null;
    const fd = openNoFollow(this.file);
    if (fd == null) return null;
    try {
      const st = fstatSync(fd);
      if (st.ino !== this.ino || st.size < loc.offset + loc.length) return null;
      const line = Buffer.allocUnsafe(loc.length);
      let read = 0;
      while (read < line.length) {
        const n = readSync(fd, line, read, line.length - read, loc.offset + read);
        if (!n) return null;
        read += n;
      }
      const entry: unknown = JSON.parse(line.toString("utf8"));
      if (!isEntry(entry) || entry.id !== loc.entryId) return null;
      const blocks = loc.inMessage ? entry.message?.content : entry.content;
      const block = Array.isArray(blocks) ? blocks[loc.index] : null;
      if (block?.type !== "image" || !("data" in block)) return null;
      return { type: "image", mimeType: block.mimeType, data: block.data };
    } catch {
      return null;
    } finally {
      closeSync(fd);
    }
  }

  dispose(): void {
    this.disposed = true;
    clearImmediate(this.continuation);
    this.continuation = undefined;
    this.images.clear();
    this.partial = [];
    this.suspend();
  }
  suspend() {
    this.watcher?.close();
    this.watcher = null;
    if (this.poll) clearInterval(this.poll);
    this.poll = null;
    clearImmediate(this.continuation);
    this.continuation = undefined;
  }
}

/** Stream complete JSONL records without searching keys or encoded images.
 * Bound each read and yield to newer queries between chunks. */
export async function searchTranscript(file: string, query: string, current = () => true): Promise<string | null> {
  const q = query.toLowerCase();
  let hit: string | null = null;
  function match(value: unknown) {
    if (typeof value !== "string" || hit) return;
    const i = value.toLowerCase().indexOf(q);
    if (i >= 0)
      hit = value
        .slice(Math.max(0, i - 60), i + q.length + 60)
        .replace(/\s+/g, " ")
        .trim();
  }
  const decoder = new JsonlDecoder((entry) => {
    if (hit || !isEntry(entry)) return;
    match(entry.summary);
    const content = entry.message?.content ?? entry.content;
    if (Array.isArray(content)) {
      for (const block of content) if (block.type === "text") match(block.text);
    } else match(content);
  });
  const fd = openNoFollow(file);
  if (fd === null) return null;
  try {
    const size = fstatSync(fd).size;
    if (!size) return null;
    const buf = Buffer.allocUnsafe(256 * 1024);
    for (let offset = 0; offset < size && current();) {
      const n = await new Promise<number>((resolve, reject) =>
        read(fd, buf, 0, Math.min(buf.length, size - offset), offset, (err, n) => (err ? reject(err) : resolve(n))),
      );
      if (!n) break;
      decoder.push(buf.subarray(0, n));
      offset += n;
      if (hit) return hit;
    }
    decoder.end();
    return hit;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** A session has at most one watched transcript. Each reset or batch invalidates
 * the renderer's cached snapshot, even after eviction and reopening the same file. */
export class TranscriptHistory {
  private watcher: TranscriptTail | null = null;
  private current: string | null = null;
  private generation = 0;
  private rows: SessionEntry[] = [];

  constructor(private readonly onBatch: (entries: SessionEntry[], reset: boolean, replay: boolean) => void) {}

  get file() {
    return this.current;
  }
  get entries() {
    return this.rows;
  }
  get version() {
    return this.generation;
  }
  get tail() {
    return this.watcher;
  }

  select(file: string | null): void {
    this.release();
    this.current = file;
    if (file)
      this.watcher = new TranscriptTail(file, (batch, reset, replay) => {
        this.rows = reset ? batch : mergeEntries(this.rows, batch);
        this.generation++;
        this.onBatch(batch, reset, replay);
      });
  }

  release(): void {
    this.watcher?.dispose();
    this.watcher = null;
    this.current = null;
    this.rows = [];
    this.generation++;
  }
}

import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Read a regular file's text (null when missing, not a regular file or too large). Non-blocking
 * open: a FIFO or device in an imported profile must never hang the main process.
 */
export function readRegularText(file: string, maxBytes = 16 * 1024 * 1024): string | null {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n <= 0) break;
      read += n;
    }
    return buf.subarray(0, read).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/** Read JSON, merging over defaults; corrupt or missing files yield the defaults. */
export function readJson<T extends object>(file: string, defaults: T): T {
  try {
    const text = readRegularText(file);
    if (text == null) return structuredClone(defaults);
    const parsed = JSON.parse(text) as Partial<T>;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return structuredClone(defaults);
    return { ...structuredClone(defaults), ...parsed };
  } catch {
    return structuredClone(defaults);
  }
}

export function readJsonRaw<T>(file: string): T | null {
  try {
    const text = readRegularText(file);
    return text == null ? null : (JSON.parse(text) as T);
  } catch {
    return null;
  }
}

/**
 * Atomic write: a fresh temp file in the same dir (never an existing path) + rename. The rename
 * replaces a symlink at `file` instead of writing through it.
 */
export function writeJson(file: string, value: unknown, mode?: number): void {
  writeText(file, `${JSON.stringify(value, null, 2)}\n`, mode);
}

export function writeText(file: string, text: string, mode?: number): void {
  writeAtomic(file, text, mode);
}

export function writeAtomic(file: string, text: string | Uint8Array, mode?: number): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, text, { flag: "wx", ...(mode ? { mode } : {}) });
  try {
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Serializes read-modify-write cycles per key (e.g. per profile file). */
export class KeyedMutex {
  private chains = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }
}

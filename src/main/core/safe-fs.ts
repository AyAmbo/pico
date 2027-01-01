// File access for paths that a container (i.e. the agent) can write to.
// Never follow symlinks and never leave the expected root.
import { closeSync, constants, fstatSync, lstatSync, openSync, read, readSync, realpathSync } from "node:fs";
import { chmod, writeFile, copyFile, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/** true when `child` is `root` or below it (lexical, after resolve). */
export function isInside(child: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(child));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Open a regular file without following a final symlink. Returns null when unsafe or missing. */
export function openNoFollow(path: string): number | null {
  try {
    // O_NONBLOCK: a FIFO planted by the agent must not hang the main process.
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) {
      closeSync(fd);
      return null;
    }
    return fd;
  } catch {
    return null;
  }
}

/** Read up to the initial file length, yielding to IPC between chunks.
 * The buffer is reused. Consume each chunk before the next read. */
export async function readChunksNoFollow(file: string, consume: (chunk: Buffer) => void, current: () => boolean): Promise<void> {
  const fd = openNoFollow(file);
  if (fd === null) return;
  try {
    const size = fstatSync(fd).size;
    if (!size) return;
    const buf = Buffer.allocUnsafe(Math.min(size, 256 * 1024));
    for (let offset = 0; offset < size && current();) {
      const n = await new Promise<number>((resolve, reject) =>
        read(fd, buf, 0, Math.min(buf.length, size - offset), offset, (err, n) => (err ? reject(err) : resolve(n))),
      );
      if (!n) break;
      consume(buf.subarray(0, n));
      offset += n;
    }
  } finally {
    closeSync(fd);
  }
}

/** Publish a verified file or in-memory draft atomically, even over the source. */
export async function copyDescriptorAtomic(source: number | { text: string }, destination: string, privateCopy = false): Promise<void> {
  const dir = await mkdtemp(join(dirname(destination), ".pico-copy-"));
  const temp = join(dir, "snapshot");
  try {
    if (typeof source !== "number") await writeFile(temp, source.text, { flag: "wx", mode: 0o600 });
    else {
      const fd = source;
      const size = fstatSync(fd).size;
      await copyFile("/proc/self/fd/" + fd, temp, constants.COPYFILE_EXCL);
      if ((await stat(temp)).size !== size || fstatSync(fd).size !== size) {
        throw new Error("The file changed during the copy. Try again when it is idle.");
      }
    }
    const previous = lstatSync(destination, { throwIfNoEntry: false });
    await chmod(temp, !privateCopy && previous?.isFile() ? previous.mode & 0o777 : 0o600);
    await rename(temp, destination);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

export async function copyPrivateFile(source: string, destination: string): Promise<void> {
  const fd = openNoFollow(source);
  if (fd === null) throw new Error("Could not open a regular file for copying.");
  try {
    await copyDescriptorAtomic(fd, destination, true);
  } finally {
    closeSync(fd);
  }
}

/** Operations that parse an entire file must never treat an oversized prefix as complete. */
export function readCompleteFile(path: string, limit: number): Buffer {
  const fd = openNoFollow(path);
  if (fd === null) throw new Error("Could not open the transcript.");
  try {
    const size = fstatSync(fd).size;
    if (size > limit) throw new Error("Transcript too large for this operation. Export the JSONL file to keep a complete copy.");
    const data = readBytes(fd, 0, size);
    if (data.length !== size) throw new Error("Could not read the entire transcript.");
    if (fstatSync(fd).size !== size) throw new Error("Transcript changed. Try again when the session is idle.");
    return data;
  } finally {
    closeSync(fd);
  }
}

function readBytes(fd: number, offset: number, len: number): Buffer {
  const buf = Buffer.alloc(len);
  let read = 0;
  while (read < len) {
    const n = readSync(fd, buf, read, len - read, offset + read);
    if (n <= 0) break;
    read += n;
  }
  return buf.subarray(0, read);
}

/** Read (part of) a regular file without following symlinks. */
export function readNoFollow(path: string, opts: { offset?: number; maxBytes?: number } = {}): { data: Buffer; size: number } | null {
  const fd = openNoFollow(path);
  if (fd == null) return null;
  try {
    const size = fstatSync(fd).size;
    const offset = Math.min(opts.offset ?? 0, size);
    const len = Math.max(0, Math.min(size - offset, opts.maxBytes ?? Number.MAX_SAFE_INTEGER));
    return { data: readBytes(fd, offset, len), size };
  } finally {
    closeSync(fd);
  }
}

export function readTextNoFollow(path: string, maxBytes = 8 * 1024 * 1024): string | null {
  const r = readNoFollow(path, { maxBytes });
  return r ? r.data.toString("utf8") : null;
}

/** A regular file (not a symlink) inside `root`. */
export function isRegularFileInside(path: string, root: string): boolean {
  if (!isInside(path, root)) return false;
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * A directory used as a container mount source must be a real directory (not a symlink) that
 * resolves inside `root`. Imported profiles can contain symlinks; they must never widen access.
 */
export function assertContainedDir(path: string, root: string): void {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new Error(`Missing folder: ${path}`);
  }
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`Refusing to mount ${path}: not a real folder inside the profile.`);
  const real = realpathSync(path);
  const rootReal = realpathSync(root);
  if (!isInside(real, rootReal)) throw new Error(`Refusing to mount ${path}: it resolves outside the profile.`);
}

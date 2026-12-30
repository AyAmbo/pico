// Files tab: browse/preview/modify the session workspace and granted folders.
// The workspace is writable by the agent, so every operation works on a descriptor that is opened
// without following the final symlink and then verified via /proc/self/fd to really be inside the
// root (no check-then-use window). Writes go through /proc/self/fd/<dirfd>/<name>.
import { randomUUID } from "node:crypto";
import {
  linkSync,
  renameSync,
  writeFileSync,
  readFileSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { access, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { validFilePath, resolveReference, type FileTarget } from "@shared/review";
import type { FileNode, FileRoot, Policy } from "@shared/types";
import { isApproved } from "../policy/grant-approval";
import { AGENT } from "../sessions/layout";

const MAX_READ = 512 * 1024;
const MAX_IMAGE = 16 * 1024 * 1024;

function rasterType(buf: Buffer) {
  const head = buf.toString("latin1", 0, 12);
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (head.startsWith("\xff\xd8\xff")) return "jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "webp";
}

function readPrefix(fd: number, size: number) {
  const buf = Buffer.alloc(size);
  let n = 0;
  while (n < size) {
    const r = readSync(fd, buf, n, size - n, n);
    if (!r) break;
    n += r;
  }
  return buf.subarray(0, n);
}

const IGNORED = new Set([".git", "node_modules", ".venv", "__pycache__", ".cache", "dist", "build", ".next"]);

const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

interface Opened {
  fd: number;
  /** Path the descriptor really refers to */
  real: string;
  /** /proc path usable for further operations relative to the descriptor */
  proc: string;
}

const DIR_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_DIRECTORY;
const at = (dirFd: number, name: string) => `/proc/self/fd/${dirFd}/${name}`;

/** Remove `name` inside the directory `dirFd` without following symlinks at any level. */
function removeAt(dirFd: number, name: string): void {
  let st;
  try {
    st = lstatSync(at(dirFd, name));
  } catch {
    return;
  }
  if (!st.isDirectory()) {
    unlinkSync(at(dirFd, name)); // removes a symlink itself, never its target
    return;
  }
  const child = openSync(at(dirFd, name), DIR_FLAGS); // fails if swapped for a symlink
  try {
    for (const entry of readdirSync(`/proc/self/fd/${child}`)) removeAt(child, entry);
  } finally {
    closeSync(child);
  }
  rmdirSync(at(dirFd, name));
}

/** `name`, or "stem-n.ext" when an entry of that name already exists in the directory. */
function freeName(dirFd: number, name: string): string {
  const exists = (n: string) => !!lstatSync(at(dirFd, n), { throwIfNoEntry: false });
  if (!exists(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; i < 10_000; i++) {
    const n = `${stem}-${i}${ext}`;
    if (!exists(n)) return n;
  }
  throw new Error(`No free name for ${name}`);
}

/** Open a path without following a final symlink; null for symlinks. */
function openSource(path: string): number | null {
  try {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ELOOP") return null; // a symlink: not copied
    throw err;
  }
}

/**
 * Copy the already opened source `src` into `dirFd/name`. Children are opened relative to the
 * source descriptor (a granted folder used as a source may be modified by the agent meanwhile).
 */
function copyFd(src: number, dirFd: number, name: string): void {
  const st = fstatSync(src);
  if (st.isDirectory()) {
    try {
      mkdirSync(at(dirFd, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const child = openSync(at(dirFd, name), DIR_FLAGS);
    try {
      for (const entry of readdirSync(`/proc/self/fd/${src}`)) {
        const c = openSource(at(src, entry));
        if (c == null) continue;
        try {
          copyFd(c, child, entry);
        } finally {
          closeSync(c);
        }
      }
    } finally {
      closeSync(child);
    }
    return;
  }
  if (!st.isFile()) return;
  let out: number;
  try {
    out = openSync(at(dirFd, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, st.mode & 0o777);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") return; // keep existing files
    throw err;
  }
  try {
    const buf = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = readSync(src, buf, 0, buf.length, null);
      if (n <= 0) break;
      let off = 0;
      while (off < n) off += writeSync(out, buf, off, n - off);
    }
  } finally {
    closeSync(out);
  }
}

export class FileService {
  roots(policy: Policy, workspaceHost: string, container: boolean, scopes: string[]): FileRoot[] {
    const roots: FileRoot[] = [
      { id: "workspace", label: "Workspace", hostPath: workspaceHost, agentPath: container ? AGENT.workspace : workspaceHost, mode: policy.workspaceMode },
    ];
    for (const g of policy.grants) {
      if (!isApproved(g, scopes) || !g.canonical) continue;
      let file = false;
      try {
        file = statSync(g.canonical).isFile();
      } catch {
        continue;
      }
      roots.push({ id: g.id, label: g.name, hostPath: g.canonical, agentPath: container ? `${AGENT.grants}/${g.name}` : g.hostPath, mode: g.mode, file });
    }
    return roots;
  }

  /** Open `rel` inside `root` and verify the descriptor's real location. */
  private async openVerified(root: FileRoot, rel: string, dir: boolean): Promise<Opened> {
    if (isAbsolute(rel)) throw new Error("Absolute paths are not allowed");
    const rootReal = await realpath(root.hostPath);
    const target = resolve(rootReal, rel || ".");
    if (!inside(target, rootReal)) throw new Error("Path escapes the root");
    const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (dir ? constants.O_DIRECTORY : 0);
    const fd = openSync(target, flags);
    try {
      const real = readlinkSync(`/proc/self/fd/${fd}`);
      if (!inside(real, rootReal)) throw new Error("Path escapes the root via a symlink");
      const st = fstatSync(fd);
      if (dir ? !st.isDirectory() : !st.isFile()) throw new Error(dir ? "Not a folder" : "Not a file");
      return { fd, real, proc: `/proc/self/fd/${fd}` };
    } catch (err) {
      closeSync(fd);
      throw err;
    }
  }

  async bytes(root: FileRoot, rel: string, limit: number) {
    const f = await this.openVerified(root, rel, false);
    try {
      const size = fstatSync(f.fd).size;
      if (size > limit) throw Error("Too large for summary.");
      const buf = Buffer.alloc(size);
      const bytes = readSync(f.fd, buf, 0, size, 0);
      return buf.subarray(0, bytes);
    } finally {
      closeSync(f.fd);
    }
  }

  /** Link discovery only inspects metadata. No file contents, directory scans or workspace creation. */
  async reference(roots: FileRoot[], value: string): Promise<Omit<FileTarget, "line"> | null> {
    const target = validFilePath(value) && resolveReference(roots, value);
    if (!target) return null;
    const { root, rel } = target;
    if (rel && (isAbsolute(rel) || rel.split("/").some((part) => !part || part === "."))) return null;
    let parent: Opened | undefined;
    try {
      if (rel) parent = await this.openVerified(root, dirname(rel), true);
      const path = parent ? at(parent.fd, basename(rel)) : root.hostPath;
      const st = await lstat(path);
      const kind = st.isDirectory() ? "dir" : st.isFile() ? "file" : null;
      if (!kind || (kind === "file" && value.endsWith("/"))) return null;
      await access(path, kind === "dir" ? constants.R_OK | constants.X_OK : constants.R_OK);
      return { root, rel, kind };
    } catch {
      // Old transcripts routinely mention renamed, temporary or no longer shared paths.
      return null;
    } finally {
      if (parent) closeSync(parent.fd);
    }
  }

  /** For display / reveal only (not used for reads or writes). */
  async resolveInside(root: FileRoot, rel: string): Promise<string> {
    const o = await this.openVerified(root, rel, false).catch(() => this.openVerified(root, rel, true));
    closeSync(o.fd);
    return o.real;
  }

  async list(root: FileRoot, rel: string): Promise<FileNode[]> {
    if (root.file) {
      const f = await this.openVerified(root, "", false);
      try {
        const st = fstatSync(f.fd);
        return [{ name: basename(f.real), rel: "", kind: "file", size: st.size, mtime: st.mtimeMs }];
      } finally {
        closeSync(f.fd);
      }
    }
    const d = await this.openVerified(root, rel, true);
    try {
      const rootReal = await realpath(root.hostPath);
      const names = await readdir(d.proc, { withFileTypes: true });
      const out: FileNode[] = [];
      for (const e of names) {
        const relPath = relative(rootReal, join(d.real, e.name));
        try {
          const st = await lstat(join(d.proc, e.name));
          out.push({ name: e.name, rel: relPath, kind: st.isSymbolicLink() ? "symlink" : st.isDirectory() ? "dir" : "file", size: st.size, mtime: st.mtimeMs });
        } catch {
          out.push({ name: e.name, rel: relPath, kind: "symlink", size: 0, mtime: 0 });
        }
      }
      return out.sort((a, b) => (a.kind === "dir" ? 0 : 1) - (b.kind === "dir" ? 0 : 1) || a.name.localeCompare(b.name));
    } finally {
      closeSync(d.fd);
    }
  }

  async read(root: FileRoot, rel: string, { previewImages = false } = {}) {
    const f = await this.openVerified(root, rel, false);
    try {
      const size = fstatSync(f.fd).size;
      // Only a user-opened preview can request an image. Agent text reads keep their original limit.
      const type = previewImages && size <= MAX_IMAGE && rasterType(readPrefix(f.fd, Math.min(12, size)));
      if (type) {
        const data = readPrefix(f.fd, size).toString("base64");
        return { text: null, size, binary: true, truncated: false, image: `data:image/${type};base64,${data}` };
      }
      const slice = readPrefix(f.fd, Math.min(MAX_READ, size));
      const binary = slice.includes(0) || (size <= MAX_READ && !Buffer.from(slice.toString("utf8")).equals(slice));
      return { text: binary ? null : slice.toString("utf8"), size, binary, truncated: size > MAX_READ };
    } finally {
      closeSync(f.fd);
    }
  }

  /** Replace one regular file through a checked directory. Never follow a
   * planted symlink or change the contents of another hard link in place. */
  async replaceText(root: FileRoot, rel: string, content: string, previous: string | null, check: () => void) {
    if (root.mode !== "rw" || root.file || !rel || isAbsolute(rel) || rel.split("/").some((part) => !part || part === "." || part === ".."))
      throw Error("Choose a writable project file.");
    const parent = dirname(rel);
    if (parent !== "." && previous === null) {
      check();
      await this.mkdir(root, parent);
    }
    const d = await this.openVerified(root, parent, true);
    try {
      check();
      const dest = at(d.fd, basename(rel));
      const st = lstatSync(dest, { throwIfNoEntry: false });
      if (st && (!st.isFile() || st.size > MAX_READ)) throw Error("Not a regular text file under 512 KiB.");
      if (st) {
        const src = openSync(dest, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          if (previous == null || !fstatSync(src).isFile() || fstatSync(src).size > MAX_READ || !readFileSync(src).equals(Buffer.from(previous)))
            throw Error("File changed. Read it again first.");
        } finally {
          closeSync(src);
        }
      } else if (previous !== null) throw Error("File was removed.");
      const temp = at(d.fd, ".pico-" + randomUUID());
      const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        try {
          writeFileSync(fd, content);
          // Creation applies the process umask. Preserve the existing file's
          // ordinary mode bits on the new descriptor before replacing it.
          if (st) fchmodSync(fd, st.mode & 0o777);
        } finally {
          closeSync(fd);
        }
        if (previous === null) {
          linkSync(temp, dest);
          unlinkSync(temp);
        } else renameSync(temp, dest);
      } catch (e) {
        unlinkSync(temp);
        throw e;
      }
    } finally {
      closeSync(d.fd);
    }
  }

  /** Open a file for "Save as…": the descriptor is taken now, the copy happens after the dialog. */
  async openForCopy(root: FileRoot, rel: string): Promise<{ fd: number; name: string; close: () => void }> {
    const f = await this.openVerified(root, rel, false);
    return { fd: f.fd, name: basename(f.real), close: () => closeSync(f.fd) };
  }

  /**
   * Copy host files/folders into the root. Every destination level is created below a verified
   * descriptor; files are created with O_EXCL|O_NOFOLLOW so nothing is ever written through a
   * link the agent planted. Existing names are skipped; source symlinks are not copied.
   */
  /**
   * Copy files/folders into `rel`. An existing entry is never overwritten or silently kept: the
   * copy gets a free name ("notes-2.txt"). Returns the names actually used, in order.
   */
  async upload(root: FileRoot, rel: string, sources: string[], protect: string[] = []): Promise<string[]> {
    const names: string[] = [];
    if (root.mode !== "rw" || root.file) throw new Error("This location is read-only");
    const d = await this.openVerified(root, rel, true);
    try {
      const rootReal = await realpath(root.hostPath);
      for (const src of sources) {
        const fd = openSource(src);
        if (fd == null) continue;
        try {
          // Checks apply to what was actually opened, not to a path that may have changed.
          const actual = readlinkSync(`/proc/self/fd/${fd}`);
          if (actual !== src) throw new Error(`${src} changed while copying`);
          if (inside(actual, rootReal) || inside(rootReal, actual)) throw new Error(`Cannot copy ${src} into itself`);
          for (const p of protect) if (inside(actual, p) || inside(p, actual)) throw new Error(`${src} overlaps pico's data folder`);
          const name = freeName(d.fd, basename(actual));
          copyFd(fd, d.fd, name);
          names.push(name);
        } finally {
          closeSync(fd);
        }
      }
    } finally {
      closeSync(d.fd);
    }
    return names;
  }

  async mkdir(root: FileRoot, rel: string): Promise<void> {
    if (root.mode !== "rw" || root.file) throw new Error("This location is read-only");
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (!parts.length || isAbsolute(rel) || parts.some((p) => p === ".." || p === ".")) throw new Error("Invalid folder name");
    // Create one level at a time below a verified directory descriptor; never follow a symlink.
    let cur = "";
    for (const part of parts) {
      const d = await this.openVerified(root, cur, true);
      try {
        await mkdir(join(d.proc, part)).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== "EEXIST") throw err;
        });
      } finally {
        closeSync(d.fd);
      }
      cur = cur ? `${cur}/${part}` : part;
    }
    const last = await this.openVerified(root, cur, true);
    closeSync(last.fd);
  }

  /** Permanently delete, relative to a verified parent directory (symlinks are removed, not followed). */
  /** Permanently delete, walking descendants by descriptor; symlinks are unlinked, never followed. */
  async remove(root: FileRoot, rel: string): Promise<void> {
    if (root.mode !== "rw" || root.file) throw new Error("This location is read-only");
    if (!rel || rel === "." || isAbsolute(rel)) throw new Error("Refusing to delete the root");
    const name = basename(rel);
    if (name === ".." || name === ".") throw new Error("Invalid name");
    const d = await this.openVerified(root, dirname(rel), true);
    try {
      removeAt(d.fd, name);
    } finally {
      closeSync(d.fd);
    }
  }

  /** Paths for @-mention completion, in the agent's coordinate system. */
  async complete(roots: FileRoot[], prefix: string, limit = 50): Promise<string[]> {
    const q = prefix.toLowerCase();
    const out: string[] = [];
    // Each root gets its own share so a big workspace cannot crowd out granted folders.
    const share = Math.max(10, Math.ceil(limit / Math.max(1, roots.length)));
    for (const root of roots) {
      const rootStart = out.length;
      const full = () => out.length - rootStart >= share;
      if (root.file) {
        if (!q || root.agentPath.toLowerCase().includes(q)) out.push(root.agentPath);
        continue;
      }
      const stack: { rel: string; depth: number }[] = [{ rel: "", depth: 0 }];
      let scanned = 0;
      while (stack.length && !full() && scanned < 4000) {
        const { rel, depth } = stack.pop() as { rel: string; depth: number };
        let d: Opened;
        try {
          d = await this.openVerified(root, rel, true); // every directory is re-verified
        } catch {
          continue;
        }
        try {
          const entries = await readdir(d.proc, { withFileTypes: true });
          for (const e of entries) {
            scanned++;
            if (IGNORED.has(e.name)) continue;
            const childRel = rel ? `${rel}/${e.name}` : e.name;
            const display = root.id === "workspace" ? childRel : `${root.agentPath}/${childRel}`;
            if (!q || display.toLowerCase().includes(q)) out.push(e.isDirectory() ? `${display}/` : display);
            if (e.isDirectory() && depth < 5) stack.push({ rel: childRel, depth: depth + 1 });
            if (full()) break;
          }
        } finally {
          closeSync(d.fd);
        }
      }
    }
    return out.sort((a, b) => a.length - b.length).slice(0, limit);
  }
}

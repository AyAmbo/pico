import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, watch, type FSWatcher } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { Profile } from "@shared/types";
import { readJsonRaw, writeJson } from "../core/json-store";
import { logger } from "../core/log";
import { newId } from "../app/paths";

const log = logger("profiles");
export const PROFILE_COLORS = ["#ff7a1a", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#3b82f6", "#14b8a6", "#22c55e"];

interface ProfileFile {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  version: 1;
}

export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "profile";
}

export class ProfileService {
  private watcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private followUps: NodeJS.Timeout[] = [];
  private cache: Profile[] = [];
  unavailable: string[] = [];

  /** Host-owned map profile id → folder (next to the profiles folder, not inside a profile). */
  private get indexFile(): string {
    return join(dirname(this.root), "profile-index.json");
  }

  constructor(
    private readonly root: string,
    private readonly onChange: (profiles: Profile[]) => void,
  ) {
    mkdirSync(root, { recursive: true });
    this.cache = this.scan();
  }

  dir(p: Profile | string): string {
    const folder = typeof p === "string" ? (this.get(p)?.folder ?? p) : p.folder;
    return join(this.root, folder);
  }

  list(): Profile[] {
    return this.cache;
  }

  get(id: string): Profile | undefined {
    return this.cache.find((p) => p.id === id);
  }

  /** Scan the profiles dir. Folders dropped in via the file manager are picked up here. */
  scan(): Profile[] {
    this.unavailable = [];
    const out: Profile[] = [];
    let entries: string[] = [];
    try {
      entries = readdirSync(this.root);
    } catch {
      return out;
    }
    // Which folder owns which id is remembered outside the profiles (host-owned): a copy of a
    // profile dropped in under another name never takes over the original's id — and with it the
    // approvals (folder grants, host sessions) that are bound to that id.
    const hadIndex = existsSync(this.indexFile);
    const index = readJsonRaw<Record<string, string>>(this.indexFile) ?? {};
    const found: { folder: string; data: ProfileFile }[] = [];
    for (const folder of entries.sort()) {
      // One malformed folder (dropped in via the file manager) must never break the scan.
      try {
        const data = this.adopt(folder);
        if (data) found.push({ folder, data });
      } catch (err) {
        this.unavailable.push(folder);
        log.warn(`ignoring profile folder ${folder}: ${(err as Error).message}`);
      }
    }
    // Keep an unreadable profile's identity reserved while it is being
    // restored. A second folder must not acquire its machine approvals.
    const unavailable = new Set(this.unavailable);
    const reserved = Object.entries(index).filter(([, folder]) => unavailable.has(folder));
    const owner = new Map<string, string>(reserved);
    for (const { folder, data } of found) {
      const cur = owner.get(data.id);
      if (!cur || index[data.id] === folder) owner.set(data.id, folder);
    }
    const nextIndex: Record<string, string> = Object.fromEntries(reserved);
    for (const f of found) {
      let data = f.data;
      if (owner.get(data.id) !== f.folder) {
        data = { ...data, id: newId() };
        try {
          writeJson(join(this.root, f.folder, "profile.json"), data);
        } catch (err) {
          this.unavailable.push(f.folder);
          log.warn(`ignoring profile folder ${f.folder}: ${(err as Error).message}`);
          continue;
        }
        log.info(`assigned a new id to profile folder ${f.folder} (copy of another profile)`);
      }
      if (hadIndex && !(data.id in index)) {
        // A profile new to this installation (imported, or a copy given a new id): its host-side
        // caches came from elsewhere and are discarded (pico rebuilds them when needed). A folder
        // the user merely renamed keeps its id and its caches.
        try {
          for (const cache of [".host-agent", ".host-tooling", "resources.json", "inventory.json"])
            rmSync(join(this.root, f.folder, cache), { recursive: true, force: true });
        } catch (err) {
          // Not adopted (and not indexed, so retried on the next scan) while foreign caches remain.
          this.unavailable.push(f.folder);
          log.warn(`ignoring profile folder ${f.folder}: cannot remove its host caches: ${(err as Error).message}`);
          continue;
        }
      }
      nextIndex[data.id] = f.folder;
      const text = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.slice(0, 200) : fallback);
      out.push({
        id: data.id,
        name: text(data.name, f.folder),
        color: text(data.color, PROFILE_COLORS[0] as string),
        createdAt: text(data.createdAt, new Date(0).toISOString()),
        folder: f.folder,
      });
    }
    if (JSON.stringify(nextIndex) !== JSON.stringify(index)) {
      try {
        writeJson(this.indexFile, nextIndex);
      } catch (err) {
        log.warn("cannot write the profile index", err);
      }
    }
    return out;
  }

  /** Read (or adopt) one profile folder; null when it is not a usable profile. */
  private adopt(folder: string): ProfileFile | null {
    const dir = join(this.root, folder);
    if (folder.startsWith(".") || !lstatSync(dir).isDirectory()) return null;
    this.validateLayout(dir);
    return this.readProfile(dir, folder);
  }

  private validateLayout(dir: string): void {
    // Symlinked infrastructure would let an imported profile redirect pico's writes elsewhere, and
    // anything but a real file/folder (FIFO, device, a folder named profile.json…) is malformed.
    const kinds: [string, "dir" | "file"][] = [
      ["agent", "dir"],
      ["sessions", "dir"],
      ["agent/credentials", "dir"],
      [".host-agent", "dir"],
      [".host-tooling", "dir"],
      ["profile.json", "file"],
      ["policy.json", "file"],
      ["container.json", "file"],
      ["providers.json", "file"],
      ["resources.json", "file"],
      ["inventory.json", "file"],
    ];
    for (const [sub, kind] of kinds) {
      const st = lstatSync(join(dir, sub), { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isSymbolicLink()) throw new Error(`${sub} is a symlink`);
      if (kind === "dir" ? !st.isDirectory() : !st.isFile()) throw new Error(`${sub} is not a ${kind === "dir" ? "folder" : "file"}`);
    }
  }

  private readProfile(dir: string, folder: string): ProfileFile | null {
    const file = join(dir, "profile.json");
    let data = readJsonRaw<ProfileFile>(file);
    if (!data || typeof data !== "object" || typeof data.id !== "string") {
      if (lstatSync(file, { throwIfNoEntry: false })) throw new Error("Cannot read profile.json. Restore the original metadata and refresh Profiles.");
      // A folder without profile.json that looks like a profile (or a plain pi agent dir) is adopted.
      if (!existsSync(join(dir, "agent")) && !existsSync(join(dir, "sessions")) && !existsSync(join(dir, "settings.json"))) return null;
      if (existsSync(join(dir, "settings.json")) && !existsSync(join(dir, "agent"))) {
        log.info(`folder ${folder} looks like a bare pi agent dir; leaving untouched`);
        return null;
      }
      data = { id: newId(), name: folder, color: PROFILE_COLORS[0] as string, createdAt: new Date().toISOString(), version: 1 };
      writeJson(file, data);
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(data.id)) {
      // An unusable path-like ID was never eligible for approvals. Preserve
      // the original file before adopting it under a fresh safe ID.
      const backup = join(dir, "profile.invalid-" + newId() + ".json");
      renameSync(file, backup);
      data = { ...data, id: newId() };
      try {
        writeJson(file, data);
      } catch (error) {
        renameSync(backup, file);
        throw error;
      }
      log.warn("Preserved invalid profile metadata before assigning a safe ID.");
    }
    return data;
  }

  refresh(): Profile[] {
    this.cache = this.scan();
    this.onChange(this.cache);
    return this.cache;
  }

  watch(): void {
    if (this.watcher) return;
    try {
      // Only the profiles folder itself is watched: a slow file-manager copy fills a new folder after
      // the first event, so each change is followed by a few later rescans.
      const rescan = () => {
        const before = JSON.stringify(this.cache);
        const next = this.scan();
        if (JSON.stringify(next) !== before) {
          this.cache = next;
          this.onChange(next);
        }
      };
      this.watcher = watch(this.root, () => {
        if (this.debounce) clearTimeout(this.debounce);
        for (const t of this.followUps) clearTimeout(t);
        this.debounce = setTimeout(rescan, 400);
        this.followUps = [3_000, 10_000, 30_000].map((ms) => {
          const t = setTimeout(rescan, ms);
          t.unref?.();
          return t;
        });
      });
    } catch (err) {
      log.warn("cannot watch profiles dir", err);
    }
  }

  dispose(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.debounce) clearTimeout(this.debounce);
    for (const t of this.followUps) clearTimeout(t);
  }

  private uniqueFolder(name: string): string {
    const base = slugify(name);
    let folder = base;
    let i = 2;
    while (existsSync(join(this.root, folder))) folder = `${base}-${i++}`;
    return folder;
  }

  create(name: string, color?: string): Profile {
    const folder = this.uniqueFolder(name);
    const dir = join(this.root, folder);
    mkdirSync(join(dir, "agent"), { recursive: true });
    mkdirSync(join(dir, "sessions"), { recursive: true });
    const data: ProfileFile = {
      id: newId(),
      name: name.trim() || "Profile",
      color: color ?? (PROFILE_COLORS[this.cache.length % PROFILE_COLORS.length] as string),
      createdAt: new Date().toISOString(),
      version: 1,
    };
    writeJson(join(dir, "profile.json"), data);
    this.refresh();
    return this.get(data.id) as Profile;
  }

  rename(id: string, name: string, color?: string): Profile {
    const p = this.require(id);
    const file = join(this.dir(p), "profile.json");
    const data = readJsonRaw<ProfileFile>(file) ?? { id, name, color: p.color, createdAt: p.createdAt, version: 1 as const };
    writeJson(file, { ...data, name: name.trim() || data.name, color: color ?? data.color });
    this.refresh();
    return this.require(id);
  }

  // A rescan (including after a crash) must never adopt half of a copy.
  private publishCopy(data: ProfileFile, copy: (dir: string) => void): Profile {
    const dest = join(this.root, this.uniqueFolder(data.name));
    const staging = mkdtempSync(join(this.root, ".import-"));
    try {
      copy(staging);
      this.validateLayout(staging);
      for (const cache of [".host-agent", ".host-tooling"]) rmSync(join(staging, cache), { recursive: true, force: true });
      writeJson(join(staging, "profile.json"), data);
      renameSync(staging, dest);
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
    this.refresh();
    return this.require(data.id);
  }

  duplicate(id: string): Profile {
    const p = this.require(id);
    return this.publishCopy({ id: newId(), name: `${p.name} (copy)`, color: p.color, createdAt: new Date().toISOString(), version: 1 }, (dir) =>
      cpSync(this.dir(p), dir, { recursive: true, verbatimSymlinks: true }),
    );
  }

  /** Import a profile folder from anywhere (copied in). */
  importFolder(src: string): Profile {
    const source = realpathSync(src);
    if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error("Not a folder");
    const root = realpathSync(this.root);
    if (source === root || source.startsWith(root + sep)) throw new Error("This folder is already inside pico's profiles");
    const meta = readJsonRaw<ProfileFile>(join(source, "profile.json"));
    const profile = !!meta || existsSync(join(source, "agent"));
    if (!profile && !existsSync(join(source, "settings.json")) && !existsSync(join(source, "auth.json"))) {
      throw new Error("The folder is neither a pico profile nor a pi agent directory");
    }
    const id = typeof meta?.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(meta.id) && !this.get(meta.id) ? meta.id : newId();
    return this.publishCopy(
      {
        id,
        name: typeof meta?.name === "string" ? meta.name : basename(source),
        color: meta?.color ?? PROFILE_COLORS[1]!,
        createdAt: meta?.createdAt ?? new Date().toISOString(),
        version: 1,
      },
      (dir) => {
        if (profile) {
          cpSync(source, dir, { recursive: true, verbatimSymlinks: true });
        } else {
          // A plain pi agent directory becomes the agent directory of a new profile.
          mkdirSync(join(dir, "sessions"));
          cpSync(source, join(dir, "agent"), { recursive: true, verbatimSymlinks: true, filter: (s) => s !== join(source, "sessions") });
        }
      },
    );
  }

  /** Move the profile folder to the trash; deletes permanently only when `permanent` is set. */
  async delete(id: string, trash: (path: string) => Promise<void>, permanent = false): Promise<void> {
    const dir = this.dir(this.require(id));
    if (permanent) rmSync(dir, { recursive: true, force: true });
    else await trashOrExplain(trash, dir);
    this.refresh();
  }

  require(id: string): Profile {
    const p = this.get(id);
    if (!p) throw new Error(`Unknown profile ${id}`);
    return p;
  }
}

/** Marker the renderer recognizes to offer a permanent delete instead. */
export const TRASH_UNAVAILABLE = "TRASH_UNAVAILABLE";

export async function trashOrExplain(trash: (path: string) => Promise<void>, dir: string): Promise<void> {
  try {
    await trash(dir);
  } catch (err) {
    throw new Error(`${TRASH_UNAVAILABLE}: The trash is not available for ${dir} (${(err as Error).message}).`);
  }
}

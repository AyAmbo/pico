import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { groupParent, groupPath, inGroup, type RemovedSkill, type SkillAction, type SkillReview } from "@shared/skills";
import { readNoFollow, assertContainedDir } from "../core/safe-fs";
import { writeText } from "../core/json-store";
import { packSkills } from "./skill-export";
import type { ResourceEntry } from "./resources";
import { describe, inspectSkills, MAX_TEXT, skillName, type SkillBundle } from "./skill-import";

interface Installed {
  name: string;
  description: string;
  group: string;
  uid: string;
}
const indexPath = (dir: string) => join(dir, "skill-library.json");
const root = (dir: string) => join(dir, "agent", "pico-skills");
const validName = (name: unknown): name is string => typeof name === "string" && name.length <= 64 && skillName.test(name);
interface Library {
  version: 2;
  groups: string[];
  skills: Installed[];
  removed?: RemovedSkill[];
}
const maxIndex = 4 * 1024 * 1024;
const skillId = (row: Installed) => "pico-" + row.uid + "|" + row.name;

function allGroups(library: Library) {
  const paths = new Set<string>();
  let length = 0;
  for (let path of [...library.groups, ...library.skills.map((s) => s.group)]) {
    path = groupPath(path);
    while (path && !paths.has(path)) {
      length += path.length;
      if (length > maxIndex) throw Error("The group list is too large.");
      paths.add(path);
      path = groupParent(path);
    }
  }
  return [...paths].sort();
}

function index(dir: string): Library {
  const path = indexPath(dir);
  if (!lstatSync(path, { throwIfNoEntry: false })) return { version: 2, groups: [], skills: [] };
  const file = readNoFollow(path, { maxBytes: maxIndex });
  if (!file || file.size !== file.data.length) throw Error("Cannot read the skill library.");
  const saved = JSON.parse(file.data.toString());
  // Older profiles only stored a flat list. Keep the installation IDs used by every session.
  const legacy = Array.isArray(saved);
  const library: Library = legacy ? { version: 2, groups: [], skills: saved } : saved;
  if (library?.version !== 2 || !Array.isArray(library.groups) || !Array.isArray(library.skills)) throw Error("Invalid skill library.");
  if (
    library.removed !== undefined &&
    (!Array.isArray(library.removed) ||
      !library.removed.every((r) => typeof r?.key === "string" && typeof r.group === "string" && Number.isFinite(r.removedAt)))
  )
    throw Error("Invalid removed skills.");
  const names = new Set<string>();
  for (const row of library.skills) {
    if (
      !validName(row?.name) ||
      names.has(row.name) ||
      typeof row.description !== "string" ||
      typeof row.group !== "string" ||
      typeof row.uid !== "string" ||
      !/^[a-f0-9-]{36}$/.test(row.uid)
    )
      throw Error("Invalid skill library.");
    names.add(row.name);
    try {
      row.group = groupPath(row.group);
    } catch (error) {
      // The old single label could contain literal slashes or be a dot.
      if (!legacy) throw error;
      row.group = row.group.trim().toLowerCase() === "ungrouped" ? "" : groupPath(row.group.replaceAll("/", "／").replaceAll(".", "．").replaceAll("\x7f", ""));
    }
  }
  library.groups = allGroups(library);
  return library;
}

function save(dir: string, library: Library) {
  library.groups = allGroups(library);
  const text = JSON.stringify(library, null, 2) + "\n";
  if (Buffer.byteLength(text) > maxIndex) throw Error("The skill library is too large.");
  writeText(indexPath(dir), text, 0o600);
}

function selected(dir: string, library: Library, ids: string[]) {
  const wanted = new Set(ids);
  const rows = library.skills.filter((row) => wanted.has(skillId(row)));
  if (!Array.isArray(ids) || !rows.length || rows.length !== ids.length) throw Error("The skill selection changed. Refresh and retry.");
  ensureRoot(dir);
  for (const row of rows) {
    const folder = join(root(dir), row.name);
    assertContainedDir(folder, root(dir));
    if (!lstatSync(join(folder, "SKILL.md"), { throwIfNoEntry: false })?.isFile()) throw Error("Missing skill: " + row.name);
  }
  return rows;
}

function ensureRoot(dir: string) {
  const agent = join(dir, "agent");
  assertContainedDir(agent, dir);
  if (!existsSync(root(dir))) mkdirSync(root(dir), { mode: 0o700 });
  assertContainedDir(root(dir), agent);
}

export function importedLibrary(dir: string) {
  const library = index(dir);
  if (library.skills.length) ensureRoot(dir);
  const skills: ResourceEntry[] = library.skills.flatMap((row) => {
    const { name, description, group, uid } = row;
    const baseDir = join(root(dir), name);
    const path = join(baseDir, "SKILL.md");
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return [];
    assertContainedDir(baseDir, root(dir));
    const source = "pico-" + uid;
    return [{ id: skillId(row), label: name, name, description, source, group, path, baseDir, origin: "top-level" as const, enabledInPi: false }];
  });
  return { skills, groups: library.groups };
}

export const importedResources = (dir: string) => importedLibrary(dir).skills;

interface Transfer {
  source: string;
  dest: string;
}
function transfer(dir: string, library: Library, moves: Transfer[]) {
  const moved: Transfer[] = [];
  try {
    for (const move of moves) {
      if (lstatSync(move.dest, { throwIfNoEntry: false })) throw Error("A skill with that name already exists.");
      renameSync(move.source, move.dest);
      moved.push(move);
    }
    save(dir, library);
  } catch (error) {
    for (const { source, dest } of moved.reverse()) renameSync(dest, source);
    throw error;
  }
}

export class SkillLibrary {
  private organization?: { dir: string; token: string; before: Library; after: string };
  private pending?: { dir: string; token: string; bundles: SkillBundle[] };
  async review(dir: string, source: string): Promise<SkillReview> {
    const bundles = await inspectSkills(source);
    const token = randomUUID();
    this.pending = { dir, token, bundles };
    return { token, skills: bundles.map((b) => b.preview) };
  }
  discard() {
    this.pending = undefined;
  }
  install(dir: string, action: Extract<SkillAction, { kind: "import" }>, existing: string[]) {
    if (!this.pending || this.pending.dir !== dir || action.token !== this.pending.token) throw Error("Choose the skills again in this profile.");
    const group = groupPath(action.group);
    const library = index(dir);
    const rows = library.skills;
    const chosen = this.pending.bundles.filter((b) => action.names.includes(b.preview.name));
    if (!chosen.length || chosen.length !== action.names.length) throw Error("Check the selected skills.");
    ensureRoot(dir);
    for (const {
      preview: { name },
    } of chosen) {
      if (existing.includes(name) || rows.some((r) => r.name === name) || lstatSync(join(root(dir), name), { throwIfNoEntry: false }))
        throw Error("A skill named " + name + " already exists. Edit the existing copy or choose another name.");
    }
    const stage = mkdtempSync(join(root(dir), ".import-"));
    const added: string[] = [];
    try {
      for (const {
        preview: { name, description, group: savedGroup },
        parts,
      } of chosen) {
        for (const part of parts) {
          const path = join(stage, name, part.path);
          mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          writeFileSync(path, part.data, { flag: "wx", mode: part.executable ? 0o700 : 0o600 });
        }
        rows.push({ name, description, group: action.restoreGroups ? groupPath(savedGroup ?? "") : group, uid: randomUUID() });
      }
      for (const {
        preview: { name },
      } of chosen) {
        renameSync(join(stage, name), join(root(dir), name));
        added.push(name);
      }
      save(dir, library);
      this.discard();
    } catch (e) {
      for (const name of added) renameSync(join(root(dir), name), join(stage, name));
      throw e;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  read(dir: string, name: string) {
    const row = index(dir).skills.find((r) => r.name === name);
    if (!row) throw Error("Skill not found in this profile.");
    ensureRoot(dir);
    const folder = join(root(dir), name);
    assertContainedDir(folder, root(dir));
    const file = readNoFollow(join(folder, "SKILL.md"), { maxBytes: MAX_TEXT });
    if (!file || file.size !== file.data.length) throw Error("Cannot read this SKILL.md.");
    return { ...row, id: skillId(row), text: file.data.toString("utf8") };
  }

  organize(dir: string, action: Extract<SkillAction, { kind: "move" | "group" | "dissolve" }>) {
    const library = index(dir);
    const before = structuredClone(library);
    if (action.kind === "move") {
      const group = groupPath(action.group);
      for (const row of selected(dir, library, action.ids)) row.group = group;
    } else {
      const path = groupPath(action.path);
      if (!path) throw Error("Enter a group name.");
      const dissolve = action.kind === "dissolve";
      const from = dissolve ? path : action.from;
      if (from !== undefined && (!from || !library.groups.includes(from))) throw Error("Group no longer exists.");
      if (!dissolve && library.groups.some((g) => g !== from && g.toLowerCase() === path.toLowerCase())) throw Error("This group already exists.");
      if (!from) library.groups.push(path);
      else {
        const to = dissolve ? groupParent(from) : path;
        if (inGroup(to, from)) throw Error("A group cannot be moved into itself.");
        const replace = (g: string) => {
          if (!inGroup(g, from)) return g;
          const suffix = g.slice(from.length + 1);
          return groupPath([to, suffix].filter(Boolean).join("/"));
        };
        const groups = library.groups.filter((g) => !dissolve || g !== from).map(replace);
        if (new Set(groups).size !== groups.length) throw Error("A subgroup with that name already exists at the destination. Rename it first.");
        library.groups = groups;
        for (const row of library.skills) row.group = replace(row.group);
      }
    }
    save(dir, library);
    const token = randomUUID();
    this.organization = { dir, token, before, after: JSON.stringify(library) };
    return token;
  }

  undoGroup(dir: string, token: string) {
    const last = this.organization;
    if (!last || last.dir !== dir || last.token !== token || last.after !== JSON.stringify(index(dir)))
      throw Error("The library changed. Cannot undo this group change.");
    save(dir, last.before);
    this.organization = undefined;
  }

  exportZip(dir: string, ids: string[]) {
    const rows = selected(dir, index(dir), ids);
    return packSkills(root(dir), rows);
  }

  removeMany(dir: string, ids: string[]) {
    const library = index(dir);
    const rows = selected(dir, library, ids);
    const trash = join(dir, "removed-skills");
    if (!existsSync(trash)) mkdirSync(trash, { mode: 0o700 });
    assertContainedDir(trash, dir);
    const removed = new Set(rows);
    library.skills = library.skills.filter((row) => !removed.has(row));
    const entries = rows.map(({ name, group }) => ({ name, group, key: name + "-" + randomUUID(), removedAt: Date.now() }));
    library.removed = [...(library.removed ?? []), ...entries];
    transfer(
      dir,
      library,
      entries.map(({ name, key }) => ({ source: join(root(dir), name), dest: join(trash, key) })),
    );
    return entries.map((e) => e.key);
  }

  removed(dir: string): RemovedSkill[] {
    const trash = join(dir, "removed-skills");
    if (!existsSync(trash)) return [];
    assertContainedDir(trash, dir);
    const saved = new Map(index(dir).removed?.map((entry) => [entry.key, entry]));
    // Earlier versions kept only the directories. Recover those as ungrouped.
    return readdirSync(trash, { withFileTypes: true })
      .flatMap((entry) => {
        const key = entry.name;
        const name = key.slice(0, -37);
        if (!entry.isDirectory() || !validName(name) || !/^-[a-f0-9-]{36}$/.test(key.slice(-37))) return [];
        const record = saved.get(key);
        return [{ key, name, group: groupPath(record?.group ?? ""), removedAt: record?.removedAt ?? lstatSync(join(trash, key)).mtimeMs }];
      })
      .sort((a, b) => b.removedAt - a.removedAt);
  }

  async restore(dir: string, keys: string[], existing: string[]) {
    const wanted = new Set(keys);
    const entries = this.removed(dir).filter((e) => wanted.has(e.key));
    if (!Array.isArray(keys) || !entries.length || entries.length !== keys.length) throw Error("Removed skills changed. Refresh and retry.");
    const trash = join(dir, "removed-skills");
    const names = new Set(existing);
    const restored: Installed[] = [];
    for (const { key, name, group } of entries) {
      if (names.has(name)) throw Error("A skill named " + name + " is already installed.");
      names.add(name);
      const folder = join(trash, key);
      assertContainedDir(folder, trash);
      const bundles = await inspectSkills(folder);
      const bundle = bundles[0];
      if (
        bundles.length !== 1 ||
        bundle?.preview.name !== name ||
        !bundle.preview.files.includes("SKILL.md") ||
        !lstatSync(join(folder, "SKILL.md"), { throwIfNoEntry: false })?.isFile()
      )
        throw Error("Check the removed skill folder for " + name + ".");
      restored.push({ name, group, uid: randomUUID(), description: bundle.preview.description });
    }
    ensureRoot(dir);
    const library = index(dir);
    if (library.skills.some((row) => restored.some((r) => r.name === row.name))) throw Error("A skill with that name already exists.");
    library.skills.push(...restored);
    library.removed = library.removed?.filter((entry) => !wanted.has(entry.key));
    transfer(
      dir,
      library,
      entries.map(({ name, key }) => ({ source: join(trash, key), dest: join(root(dir), name) })),
    );
  }

  change(dir: string, action: Extract<SkillAction, { kind: "edit" | "remove" }>) {
    const { name, original } = action;
    const current = this.read(dir, name);
    if (current.text !== original || (action.id !== undefined && current.id !== action.id))
      throw Error("The instructions changed on disk. Reopen this skill before saving.");
    if (action.kind === "remove") return this.removeMany(dir, [current.id]);
    if (action.originalGroup !== undefined && current.group !== action.originalGroup) throw Error("The group changed. Reopen this skill before saving.");
    const meta = describe(action.text);
    if (meta.name !== name) throw Error("Keep the original skill name. Import a new skill to change the command.");
    const group = groupPath(action.group);
    const library = index(dir);
    const row = library.skills.find((r) => skillId(r) === current.id)!;
    Object.assign(row, meta, { group });
    const file = join(root(dir), name, "SKILL.md");
    if (action.text !== original) writeText(file, action.text, 0o600);
    try {
      save(dir, library);
    } catch (error) {
      if (action.text !== original) writeText(file, original, 0o600);
      throw error;
    }
  }
}

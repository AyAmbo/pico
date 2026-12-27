import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { SkillAction, SkillReview } from "@shared/skills";
import { readNoFollow, assertContainedDir } from "../core/safe-fs";
import { writeJson, writeText } from "../core/json-store";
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
function groupName(value: string) {
  if (typeof value !== "string" || value.length > 60 || /[\x00-\x1f]/.test(value)) throw Error("Choose a group name of up to 60 characters.");
  return value.trim();
}
function index(dir: string): Installed[] {
  const path = indexPath(dir);
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  const file = readNoFollow(path, { maxBytes: 4 * 1024 * 1024 });
  if (!file || file.size !== file.data.length) throw Error("Cannot read the skill library.");
  const rows = JSON.parse(file.data.toString()) as Installed[];
  if (
    !Array.isArray(rows) ||
    !rows.every(
      (r) =>
        validName(r?.name) && typeof r.description === "string" && typeof r.group === "string" && typeof r.uid === "string" && /^[a-f0-9-]{36}$/.test(r.uid),
    )
  )
    throw Error("Invalid skill library.");
  return rows;
}
function ensureRoot(dir: string) {
  const agent = join(dir, "agent");
  assertContainedDir(agent, dir);
  if (!existsSync(root(dir))) mkdirSync(root(dir), { mode: 0o700 });
  assertContainedDir(root(dir), agent);
}

export function importedResources(dir: string): ResourceEntry[] {
  const rows = index(dir);
  if (!rows.length) return [];
  ensureRoot(dir);
  return rows.flatMap(({ name, description, group, uid }) => {
    const baseDir = join(root(dir), name);
    const path = join(baseDir, "SKILL.md");
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return [];
    assertContainedDir(baseDir, root(dir));
    const source = "pico-" + uid;
    return [{ id: source + "|" + name, label: name, name, description, source, group, path, baseDir, origin: "top-level" as const, enabledInPi: false }];
  });
}

export class SkillLibrary {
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
    const group = groupName(action.group);
    const rows = index(dir);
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
        preview: { name, description },
        parts,
      } of chosen) {
        for (const part of parts) {
          const path = join(stage, name, part.path);
          mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          writeFileSync(path, part.data, { flag: "wx", mode: part.executable ? 0o700 : 0o600 });
        }
        rows.push({ name, description, group, uid: randomUUID() });
      }
      for (const {
        preview: { name },
      } of chosen) {
        renameSync(join(stage, name), join(root(dir), name));
        added.push(name);
      }
      writeJson(indexPath(dir), rows, 0o600);
      this.discard();
    } catch (e) {
      for (const name of added) renameSync(join(root(dir), name), join(stage, name));
      throw e;
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  }
  read(dir: string, name: string) {
    const row = index(dir).find((r) => r.name === name);
    if (!row) throw Error("Skill not found in this profile.");
    ensureRoot(dir);
    const folder = join(root(dir), name);
    assertContainedDir(folder, root(dir));
    const file = readNoFollow(join(folder, "SKILL.md"), { maxBytes: MAX_TEXT });
    if (!file || file.size !== file.data.length) throw Error("Cannot read this SKILL.md.");
    return { ...row, text: file.data.toString("utf8") };
  }
  change(dir: string, action: Extract<SkillAction, { kind: "edit" | "remove" }>) {
    const { name, original } = action;
    const current = this.read(dir, name);
    if (current.text !== original) throw Error("The instructions changed on disk. Reopen this skill before saving.");
    const rows = index(dir);
    const folder = join(root(dir), name);
    if (action.kind === "remove") {
      const trash = join(dir, "removed-skills");
      if (!existsSync(trash)) mkdirSync(trash, { mode: 0o700 });
      assertContainedDir(trash, dir);
      const dest = join(trash, name + "-" + randomUUID());
      renameSync(folder, dest);
      try {
        writeJson(
          indexPath(dir),
          rows.filter((s) => s.name !== name),
          0o600,
        );
      } catch (error) {
        renameSync(dest, folder);
        throw error;
      }
      return;
    }
    const meta = describe(action.text);
    if (meta.name !== name) throw Error("Keep the original skill name. Import a new skill to change the command.");
    const group = groupName(action.group);
    const file = join(folder, "SKILL.md");
    if (action.text !== original) writeText(file, action.text, 0o600);
    try {
      writeJson(
        indexPath(dir),
        rows.map((s) => (s.name === name ? { ...s, ...meta, group } : s)),
        0o600,
      );
    } catch (error) {
      if (action.text !== original) writeText(file, original, 0o600);
      throw error;
    }
  }
}

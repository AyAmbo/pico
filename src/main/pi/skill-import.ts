import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { crc32 } from "node:zlib";
import { createRequire } from "node:module";

import { groupPath, type SkillPreview } from "@shared/skills";
import { readNoFollow } from "../core/safe-fs";

const load = createRequire(import.meta.url);
export const SKILL_MANIFEST = "pico-skill-groups.json";
export const MAX_BYTES = 32 * 1024 * 1024;
export const MAX_ENTRIES = 1500;
export const MAX_TEXT = 512 * 1024;
export const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function describe(text: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match || Buffer.byteLength(text) > MAX_TEXT || text.includes("\0")) throw Error("Use a UTF-8 SKILL.md under 512 KB with a YAML header.");
  const { parse } = load("yaml") as typeof import("yaml");
  const meta = parse(match[1]!, { maxAliasCount: 0, schema: "core" }) as Record<string, unknown> | null;
  const name = meta?.name,
    description = meta?.description;
  if (typeof name !== "string" || name.length > 64 || !skillName.test(name))
    throw Error("The skill name must use lowercase letters, digits and single hyphens (up to 64 characters).");
  if (typeof description !== "string" || !description.trim() || description.length > 1024) throw Error("Give " + name + " a description of 1–1024 characters.");
  return { name, description: description.trim() };
}

interface Part {
  path: string;
  data: Buffer;
  executable: boolean;
}
export interface SkillBundle {
  preview: SkillPreview;
  parts: Part[];
}

function read(path: string, limit: number) {
  const file = readNoFollow(path, { maxBytes: limit });
  if (!file || file.data.length !== file.size) throw Error("Select regular files up to 32 MB in total. Links are unsupported.");
  return file.data;
}

function include(path: string) {
  const parts = path.split("/");
  if (parts.length > 36 || path.length > 1024 || /[\\\x00-\x1f]/.test(path) || parts.some((p) => !p || p === "." || p === ".."))
    throw Error("Invalid skill path.");
  return !parts.some((p) => p.startsWith(".") || p === "node_modules" || p === "__MACOSX" || p === "__pycache__");
}

// Review exactly the bytes that will be installed. No extraction to a shell or the agent directory.
export async function inspectSkills(source: string): Promise<SkillBundle[]> {
  const files = new Map<string, Part>();
  let left = MAX_BYTES,
    count = 0;
  const add = (part: Part) => {
    if (files.has(part.path)) throw Error("Duplicate file in skill source.");
    left -= part.data.length;
    if (left < 0) throw Error("Skills exceed the 32 MB import limit.");
    files.set(part.path, part);
  };
  const folder = (dir: string, prefix = "", inSkill = false) => {
    const entries = readdirSync(dir, { withFileTypes: true });
    const inside = inSkill || entries.some((e) => e.name === "SKILL.md");
    for (const e of entries) {
      if (++count > MAX_ENTRIES) throw Error("Choose a smaller skill folder.");
      const path = prefix + e.name;
      if (!include(path)) continue;
      const file = join(dir, e.name);
      if (e.isDirectory()) folder(file, path + "/", inside);
      else if (!e.isFile()) throw Error("Skills cannot contain links or special files.");
      else if (inside || path === SKILL_MANIFEST) add({ path, data: read(file, left), executable: !!(lstatSync(file).mode & 0o111) });
    }
  };
  if (lstatSync(source).isDirectory()) folder(source);
  else if (basename(source) === "SKILL.md") add({ path: "SKILL.md", data: read(source, MAX_TEXT), executable: false });
  else {
    const { fromBufferPromise } = await import("yauzl");
    const zip = await fromBufferPromise(read(source, MAX_BYTES), { strictFileNames: true });
    try {
      if (zip.entryCount > MAX_ENTRIES) throw Error("The ZIP has too many files.");
      for await (const entry of zip.eachEntry()) {
        const path = entry.fileName;
        const mode = entry.externalFileAttributes >>> 16;
        const type = mode & 0o170000;
        if (type && type !== 0o100000 && type !== 0o040000) throw Error("Skill ZIPs cannot contain links or special files.");
        if (path.endsWith("/") || !include(path)) continue;
        if (entry.uncompressedSize > left) throw Error("Skills exceed the 32 MB import limit.");
        const stream = await zip.openReadStreamPromise(entry);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream) {
          size += chunk.length;
          if (size > entry.uncompressedSize) throw Error("Invalid ZIP size.");
          chunks.push(chunk);
        }
        const data = Buffer.concat(chunks);
        if (size !== entry.uncompressedSize || crc32(data) !== entry.crc32) throw Error("The ZIP is damaged.");
        add({ path, data, executable: !!(mode & 0o111) });
      }
    } finally {
      zip.close();
    }
  }
  // A pico export contains only group labels, never permissions or installation IDs.
  const groups = new Map<string, string>();
  const manifest = files.get(SKILL_MANIFEST);
  if (manifest && !files.has("SKILL.md")) {
    const saved = JSON.parse(manifest.data.toString("utf8"));
    if (saved?.version !== 1 || !Array.isArray(saved.skills) || saved.skills.length > MAX_ENTRIES) throw Error("Invalid skill group list.");
    for (const entry of saved.skills) {
      if (typeof entry?.name !== "string" || !skillName.test(entry.name) || groups.has(entry.name)) throw Error("Invalid skill group entry.");
      groups.set(entry.name, groupPath(entry.group));
    }
  }
  const bundles = new Map<string, SkillBundle>();
  const names = new Set<string>();
  for (const [path, file] of files) {
    if (basename(path) !== "SKILL.md") continue;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
    const meta = describe(text);
    if (names.has(meta.name)) throw Error("Duplicate skill name: " + meta.name);
    names.add(meta.name);
    bundles.set(path.slice(0, -8), { preview: { ...meta, text, files: [], group: groups.get(meta.name) }, parts: [] });
  }
  if (!bundles.size) throw Error("No SKILL.md found. Select a skill folder, SKILL.md or ZIP archive.");
  // Only include files belonging to a selected skill, even for nested bundles.
  for (const [path, part] of files) {
    let prefix = path.slice(0, path.lastIndexOf("/") + 1);
    while (prefix && !bundles.has(prefix)) prefix = prefix.slice(0, prefix.lastIndexOf("/", prefix.length - 2) + 1);
    const bundle = bundles.get(prefix);
    if (!bundle) continue;
    const local = path.slice(prefix.length);
    bundle.preview.files.push(local);
    bundle.parts.push({ ...part, path: local });
  }
  return [...bundles.values()];
}

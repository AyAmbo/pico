import { join } from "node:path";
import type { Zippable } from "fflate";
import { assertContainedDir } from "../core/safe-fs";
import { inspectSkills, MAX_BYTES, MAX_ENTRIES, SKILL_MANIFEST } from "./skill-import";

// Use the same inclusion rules as import. Paths come from the skill files, never the group labels.
export async function packSkills(root: string, rows: { name: string; group: string }[]) {
  const skills = rows.map(({ name, group }) => ({ name, group }));
  const manifest = Buffer.from(JSON.stringify({ version: 1, skills }));
  const files: Zippable = Object.create(null);
  files[SKILL_MANIFEST] = manifest;
  let bytes = manifest.length;
  let count = 1;
  const tooLarge = "Export fewer skills at once. Each ZIP must fit within 32 MB and 1,500 files.";
  for (const { name } of skills) {
    const folder = join(root, name);
    assertContainedDir(folder, root);
    const bundles = await inspectSkills(folder);
    const bundle = bundles[0];
    if (bundles.length !== 1 || bundle?.preview.name !== name) throw Error("Check the skill folder for " + name + " before exporting.");
    for (const part of bundle.parts) {
      bytes += part.data.length;
      if (++count > MAX_ENTRIES || bytes > MAX_BYTES) throw Error(tooLarge);
      const path = name + "/" + part.path;
      if (path.length > 1024 || path.split("/").length > 36) throw Error("A file path in " + name + " is too long to export.");
      const mode = part.executable ? 0o100755 : 0o100644;
      files[path] = [part.data, { os: 3, attrs: (mode << 16) >>> 0 }];
    }
  }
  const { zipSync } = await import("fflate");
  const zip = zipSync(files, { level: 0 });
  if (zip.length > MAX_BYTES) throw Error(tooLarge);
  return zip;
}

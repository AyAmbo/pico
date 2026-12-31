import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { existsSync, mkdirSync, statSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { importedLibrary, importedResources, SkillLibrary } from "../../src/main/pi/skill-library";
import { inspectSkills } from "../../src/main/pi/skill-import";
const sample = "---\nname: sample\ndescription: >\n  This is a sample.\n---\n# Sample\n";
describe("Profile skill library", () => {
  let dir: string, src: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pico-skill-"));
    src = join(dir, "test");
    mkdirSync(join(dir, "agent"));
    mkdirSync(join(src, "references"), { recursive: true });
    writeFileSync(join(src, "SKILL.md"), sample);
    writeFileSync(join(src, "references", "guide.md"), "About");
    writeFileSync(join(src, ".env"), "ignored");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("imports the reviewed copy, preserves references, guards edits and retires the old identity", async () => {
    const lib = new SkillLibrary();
    const { token, skills } = await lib.review(dir, src);
    const request = { kind: "import" as const, token, names: ["sample"], group: "Writing", enable: false };
    expect(skills[0]?.files.sort()).toEqual(["SKILL.md", "references/guide.md"]);
    writeFileSync(join(src, "SKILL.md"), sample + "changed after preview");
    expect(() => lib.install(dir + "-other", request, [])).toThrow();
    lib.install(dir, request, []);
    const first = importedResources(dir)[0]!;
    expect(first.enabledInPi).toBe(false);
    expect(lib.read(dir, "sample")).toMatchObject({ text: sample, group: "Writing", description: "This is a sample." });
    expect(() => lib.install(dir, request, [])).toThrow();
    expect(() =>
      lib.change(dir, { kind: "edit", name: "sample", group: "New", original: sample, text: sample.replace("name: sample", "name: other") }),
    ).toThrow("original");
    const second = await lib.review(dir, src);
    expect(() => lib.install(dir, { ...request, token: second.token }, [])).toThrow("already exists");
    lib.change(dir, { kind: "edit", name: "sample", group: "New", original: sample, text: sample + "updated" });
    expect(() => lib.change(dir, { kind: "remove", name: "sample", original: sample })).toThrow("disk");
    lib.change(dir, { kind: "remove", name: "sample", original: sample + "updated" });
    expect(existsSync(first.path)).toBe(false);
    expect(importedResources(dir)).toEqual([]);
    lib.install(dir, { ...request, token: second.token }, []);
    expect(importedResources(dir)[0]?.id).not.toBe(first.id);
    expect(readFileSync(join(src, "SKILL.md"), "utf8")).toBe(sample + "changed after preview");
  });
  async function installPair(lib: SkillLibrary) {
    const second = join(dir, "another");
    mkdirSync(second);
    writeFileSync(join(second, "SKILL.md"), sample.replace("name: sample", "name: other"));
    writeFileSync(join(src, "check.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    const { token } = await lib.review(dir, dir);
    lib.install(dir, { kind: "import", token, names: ["sample", "other"], group: "", enable: false }, []);
    return importedResources(dir).map((s) => s.id);
  }

  it("upgrades old flat lists without changing IDs or paths and supports empty and nested groups", async () => {
    const lib = new SkillLibrary();
    const ids = await installPair(lib);
    const path = join(dir, "skill-library.json");
    const rows = JSON.parse(readFileSync(path, "utf8")).skills;
    rows[0].group = "Earlier";
    writeFileSync(path, JSON.stringify(rows));
    const before = importedLibrary(dir);
    expect(before.groups).toEqual(["Earlier"]);
    expect(before.skills.map((s) => s.group)).toEqual(["Earlier", ""]);
    lib.organize(dir, { kind: "move", ids, group: " Development / Workflows " });
    lib.organize(dir, { kind: "group", path: "Development/Tests" });
    expect(importedLibrary(dir).groups).toEqual(["Development", "Development/Tests", "Development/Workflows", "Earlier"]);
    lib.organize(dir, { kind: "group", from: "Development", path: "Project/Code" });
    expect(importedResources(dir).map((s) => s.group)).toEqual(["Project/Code/Workflows", "Project/Code/Workflows"]);
    const token = lib.organize(dir, { kind: "dissolve", path: "Project/Code" });
    expect(importedLibrary(dir).groups).toEqual(["Earlier", "Project", "Project/Tests", "Project/Workflows"]);
    lib.undoGroup(dir, token);
    expect(importedLibrary(dir).groups).toContain("Project/Code/Tests");
    expect(() => lib.undoGroup(dir, token)).toThrow("changed");
    lib.organize(dir, { kind: "move", ids, group: "" });
    expect(importedResources(dir)).toEqual(before.skills.map((s) => ({ ...s, group: "" })));
  });

  it("rejects stale selections, overwrites, invalid paths, cycles and group collisions without partial changes", async () => {
    const lib = new SkillLibrary();
    const ids = await installPair(lib);
    const token = lib.organize(dir, { kind: "move", ids, group: "Tools/Build" });
    lib.organize(dir, { kind: "group", path: "Build" });
    const before = importedLibrary(dir);
    expect(() => lib.undoGroup(dir, token)).toThrow("changed");
    expect(() => lib.organize(dir, { kind: "move", ids, group: "Tools/../Bad" })).toThrow();
    expect(() => lib.organize(dir, { kind: "move", ids: [...ids, "old"], group: "Tools" })).toThrow();
    expect(() => lib.organize(dir, { kind: "group", path: "Build" })).toThrow("exists");
    expect(() => lib.organize(dir, { kind: "group", from: "Tools", path: "Tools/Build/More" })).toThrow("itself");
    expect(() => lib.organize(dir, { kind: "dissolve", path: "Tools" })).toThrow("subgroup");
    expect(() => lib.change(dir, { kind: "edit", name: "sample", original: sample, text: sample, originalGroup: "", group: "Build" })).toThrow("group changed");
    expect(() => lib.removeMany(dir, [ids[0]!, "stale"])).toThrow();
    expect(importedLibrary(dir)).toEqual(before);
    expect(lib.removed(dir)).toEqual([]);
  });

  it("exports only selected skill files, executable flags and labels, then reimports with new, disabled identities", async () => {
    const lib = new SkillLibrary();
    const ids = await installPair(lib);
    const skill = importedResources(dir).find((s) => s.name === "sample")!;
    lib.organize(dir, { kind: "move", ids: [skill.id], group: "Research/Tests" });
    writeFileSync(join(skill.baseDir!, ".env"), "never include this");
    const archive = join(dir, "export.zip");
    writeFileSync(archive, await lib.exportZip(dir, [skill.id]));
    const one = await inspectSkills(archive);
    expect(one).toHaveLength(1);
    expect(one[0]?.preview.files.sort()).toEqual(["SKILL.md", "check.sh", "references/guide.md"]);
    expect(one[0]?.preview.group).toEqual("Research/Tests");
    expect(one[0]?.parts.find((p) => p.path === "check.sh")?.executable).toBe(true);
    const zip = await lib.exportZip(dir, ids);
    expect(Buffer.from(zip).includes(Buffer.from(skill.source))).toBe(false);
    writeFileSync(archive, zip);
    const other = join(dir, "profile");
    mkdirSync(join(other, "agent"), { recursive: true });
    const { token, skills } = await lib.review(other, archive);
    lib.install(other, { kind: "import", token, names: skills.map((s) => s.name), group: "", restoreGroups: true, enable: false }, []);
    const restored = importedLibrary(other);
    expect(restored.groups).toEqual(["Research", "Research/Tests"]);
    expect(restored.skills.every((s) => !ids.includes(s.id) && !s.enabledInPi)).toBe(true);
    expect(lib.read(other, "sample").text).toBe(sample);
    const dest = join(other, "agent", "pico-skills", "sample");
    expect(statSync(join(dest, "check.sh")).mode & 0o111).toBeTruthy();
    expect(readFileSync(join(dest, "references", "guide.md"), "utf8")).toBe("About");
    symlinkSync(join(dir, "skill-library.json"), join(skill.baseDir!, "link"));
    await expect(lib.exportZip(dir, ids)).rejects.toThrow("links");
  });

  it("restores removed copies across restarts without inheriting grants or replacing installed names", async () => {
    const lib = new SkillLibrary();
    const ids = await installPair(lib);
    lib.organize(dir, { kind: "move", ids, group: "Research/Tests" });
    const keys = lib.removeMany(dir, ids);
    expect(importedResources(dir)).toEqual([]);
    const reopened = new SkillLibrary();
    expect(reopened.removed(dir)).toHaveLength(2);
    await expect(reopened.restore(dir, keys, ["sample"])).rejects.toThrow("already installed");
    await expect(reopened.restore(dir, [keys[0]!, "../other"], [])).rejects.toThrow();
    expect(importedResources(dir)).toEqual([]);
    await reopened.restore(dir, keys, []);
    const after = importedResources(dir);
    expect(after).toHaveLength(2);
    expect(after.every((s) => !ids.includes(s.id) && s.group === "Research/Tests" && !s.enabledInPi)).toBe(true);
    expect(reopened.removed(dir)).toEqual([]);
    expect(() => lib.removeMany(dir, ids)).toThrow("selection changed");
    expect(() => lib.change(dir, { kind: "remove", name: "sample", id: ids[0], original: sample })).toThrow("changed");
  });

  it("recovers old removed folders and rolls back a bulk restore if a destination is already occupied", async () => {
    const lib = new SkillLibrary();
    const ids = await installPair(lib);
    const keys = lib.removeMany(dir, ids);
    // Previous versions recorded no metadata about the removed folders.
    writeFileSync(join(dir, "skill-library.json"), "[]");
    const entries = lib.removed(dir);
    expect(entries).toHaveLength(2);
    const occupied = join(dir, "agent", "pico-skills", entries[1]!.name);
    mkdirSync(occupied);
    writeFileSync(join(occupied, "notes"), "Keep me");
    await expect(lib.restore(dir, keys, [])).rejects.toThrow("exists");
    expect(readFileSync(join(occupied, "notes"), "utf8")).toBe("Keep me");
    expect(
      lib
        .removed(dir)
        .map((entry) => entry.key)
        .sort(),
    ).toEqual([...keys].sort());
    expect(importedResources(dir)).toEqual([]);
    rmSync(occupied, { recursive: true });
    await lib.restore(dir, keys, []);
    expect(importedResources(dir).map((s) => s.group)).toEqual(["", ""]);
  });
  it("refuses symlinks, invalid metadata and unsafe archive entries", async () => {
    symlinkSync(join(src, "SKILL.md"), join(src, "link"));
    await expect(inspectSkills(src)).rejects.toThrow("links");
    const file = join(src, "SKILL.md");
    writeFileSync(file, sample.replace("name: sample", "name: ../bad"));
    await expect(inspectSkills(file)).rejects.toThrow("name");
    const archive = join(dir, "unsafe.zip");
    execFileSync("python3", ["-c", "import sys,zipfile; zipfile.ZipFile(sys.argv[1],'w').writestr('../SKILL.md', 'test')", archive]);
    await expect(inspectSkills(archive)).rejects.toThrow();
  });
});

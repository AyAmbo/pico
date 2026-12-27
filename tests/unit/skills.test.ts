import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { importedResources, SkillLibrary } from "../../src/main/pi/skill-library";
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

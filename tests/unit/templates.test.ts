import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it, onTestFinished, vi } from "vitest";
import { BUILTINS, packageList, parseTemplate, type TemplateDraft } from "@shared/templates";
import { TemplateStore, TemplateImages, templateRecipe, readTemplateFile } from "../../src/main/container/templates";
import { newSessionMeta, SessionStore } from "../../src/main/sessions/session-store";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pico-templates-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, templates: new TemplateStore(dir) };
}
const example: TemplateDraft = { name: "My work", base: "standard", apt: ["tree"], pip: ["requests==2.32.5"], npm: ["@scope/demo@1.2.3"] };
it("pins the recipe per session independently of future edits, deletion and other profiles", () => {
  const { dir, templates } = fixture();
  expect(templates.get().id).toBe("standard");
  const one = templates.save(example);
  templates.setDefault(one.id);
  const store = new SessionStore(dir);
  store.save({ ...newSessionMeta("abc", "container"), template: templates.get(), rememberedApt: ["sqlite3"] });
  const two = templates.save({ ...example, name: "New version", apt: ["cmake"] }, one);
  expect(two).toMatchObject({ id: one.id, version: 2 });
  expect(() => templates.save(example, one)).toThrow(/changed/);
  expect(templates.get().apt).toEqual(["cmake"]);
  expect(fixture().templates.get().id).toBe("standard");
  templates.delete(one.id);
  expect(templates.get().id).toBe("standard");
  expect(store.get("abc")).toMatchObject({ template: one, rememberedApt: ["sqlite3"] });
  expect(() => templates.delete("minimal")).toThrow();
  expect(() => templates.save({ ...example, name: "Standard" })).toThrow();
});
it("accepts only portable package names and typed revisions", () => {
  for (const bad of ["./file", ";cat", "a\nRUN", "--index-url", "https://example.org", "$(hostname)", "a:b", "a b", "a\n", "*", {}, null]) {
    for (const kind of ["pip", "apt", "npm"] as const) expect(() => packageList(kind, [bad])).toThrow();
  }
  expect(() => packageList("apt", ["bash-"])).toThrow();
  expect(packageList("apt", ["libstdc++6", "g++", "g++"])).toEqual(["libstdc++6", "g++"]);
  expect(() => parseTemplate({ ...example, id: "standard", version: 1 })).toThrow();
  expect(() => parseTemplate({ ...example, id: "custom-abcdef001122", base: "constructor", version: 1 })).toThrow();
  expect(() => parseTemplate({ ...example, id: "../../etc", version: 1 })).toThrow();
});
it("imports only the recipe and rejects symlinks and unsafe files", () => {
  const { dir } = fixture();
  const file = join(dir, "original.json");
  writeFileSync(file, JSON.stringify({ ...example, id: "bad", run: "echo test", network: "full", credentials: "do not import" }));
  expect(readTemplateFile(file)).toEqual(example);
  symlinkSync(file, join(dir, "link"));
  expect(() => readTemplateFile(join(dir, "link"))).toThrow();
  const store = new SessionStore(dir);
  const folder = join(dir, "sessions", "sample");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "session.json"), JSON.stringify({ template: { ...example, id: "standard", version: 1 }, rememberedApt: ["--bad"] }));
  expect(store.get("sample")?.templateInvalid).toBe(true);
  expect(store.get("sample")?.rememberedApt).toBeUndefined();
});
it("reuses equivalent builds without ever executing an imported custom recipe automatically", async () => {
  const { dir, templates } = fixture();
  const t = templates.save(example);
  const exec = vi.fn(async () => ({ code: 0 }));
  const images = new TemplateImages({ imageExists: async () => false, exec } as never, { tag: () => "localhost/pico-runtime:test" } as never, dir, vi.fn());
  expect(images.tag({ ...example, name: "Different" })).toBe(images.tag(t));
  expect(images.tag({ ...example, apt: ["tree", "tree"] })).toBe(images.tag(t));
  expect(images.tag({ ...example, apt: [] })).not.toBe(images.tag(t));
  expect(images.tag(BUILTINS[0]!)).toBe("localhost/pico-runtime:test");
  expect(templateRecipe("base", t)).toContain("--only-binary=:all:");
  expect(templateRecipe("base", t)).toContain("--ignore-scripts");
  await expect(images.ensure(t, "pasta")).rejects.toThrow(/Build/);
  expect(exec).not.toHaveBeenCalled();
  await Promise.all([images.ensure(t, "pasta", true), images.ensure(t, "pasta", true)]);
  expect(exec).toHaveBeenCalledOnce();
  expect(exec).toHaveBeenCalledWith(expect.arrayContaining(["--network", "pasta", "--pull=never"]), expect.anything());
});

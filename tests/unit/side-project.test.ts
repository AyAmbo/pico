import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SideProject, copyPath } from "../../src/main/sessions/side-project";
import type { SessionController } from "../../src/main/sessions/controller";
import type { FileRoot } from "@shared/types";

let dir: string, workspace: string, root: FileRoot, c: SessionController;
function setPolicy(tools: Record<string, string> = {}) {
  writeFileSync(
    c.paths.policyFile,
    JSON.stringify({
      version: 1,
      updatedAt: "now",
      tools: { "*": "allow", ...tools },
      paths: [{ path: "/workspace", mode: "rw" }],
      denyPaths: ["/pico/policy"],
      disabledSkills: [],
    }),
  );
}
const project = (work = false, approval = async (_s: string) => {}, copy?: string) =>
  new SideProject(
    c,
    () => [root],
    work,
    copy,
    true,
    approval,
    () => {},
  );
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pico-side-"));
  workspace = join(dir, "workspace");
  mkdirSync(workspace);
  root = { id: "workspace", label: "workspace", agentPath: "/workspace", hostPath: workspace, mode: "rw" };
  c = {
    paths: { dir, workspace, policyFile: join(dir, "policy.json") },
    meta: { runtime: "container" },
    launchPlan: () => ({ runtime: "container", mounts: [{ agent: "/workspace", host: workspace, mode: "rw" }] }),
  } as unknown as SessionController;
  setPolicy();
  writeFileSync(join(workspace, "note"), "Sample");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("restricts Ask and rejects calls outside the project", async () => {
  const p = project();
  expect((await p.prepare()).names).not.toContain("write");
  await expect(p.run("write", { path: "note", content: "changed" })).rejects.toThrow();
  await expect(p.run("bash", { command: "pwd" })).rejects.toThrow();
  await expect(p.run("read", { path: "../policy.json" })).rejects.toThrow();
  symlinkSync(c.paths.policyFile, join(workspace, "link"));
  await expect(p.run("read", { path: "link" })).rejects.toThrow();
  setPolicy({ grep: "deny" });
  await expect(p.run("grep", { query: "Sample" })).rejects.toThrow();
});
it("checks approvals again before a change and respects read-only mounts", async () => {
  setPolicy({ write: "ask" });
  const approve = vi.fn(async () => setPolicy({ write: "deny" }));
  await expect(project(true, approve).run("write", { path: "new", content: "hi" })).rejects.toThrow();
  expect(approve).toHaveBeenCalledOnce();
  expect(existsSync(join(workspace, "new"))).toBe(false);
  setPolicy();
  root.mode = "ro";
  await expect(project(true).run("write", { path: "new", content: "hi" })).rejects.toThrow();
});
it("refuses conflicting edits and uses a separate file for the copy", async () => {
  const p = project(true);
  await p.run("read", { path: "note" });
  writeFileSync(join(workspace, "note"), "Updated");
  await expect(p.run("edit", { path: "note", oldText: "Sample", newText: "side" })).rejects.toThrow(/changed/);
  const copy = copyPath(c, "123456abcdef");
  const side = project(true, undefined, copy);
  symlinkSync(c.paths.policyFile, join(workspace, "link"));
  expect((await side.prepare()).names).not.toContain("bash");
  expect(existsSync(join(copy, "link"))).toBe(false);
  await side.run("read", { path: "note" });
  await side.run("edit", { path: "note", oldText: "Updated", newText: "side" });
  expect(readFileSync(join(copy, "note"), "utf8")).toBe("side");
  expect(readFileSync(join(workspace, "note"), "utf8")).toBe("Updated");
  await expect(side.run("bash", { command: "pwd" })).rejects.toThrow();
});

import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FileService } from "../../src/main/files/file-service";
import type { FileRoot } from "@shared/types";

function setup() {
  const base = mkdtempSync(join(tmpdir(), "pico-files-"));
  const ws = join(base, "ws");
  const outside = join(base, "outside");
  mkdirSync(ws);
  mkdirSync(outside);
  writeFileSync(join(outside, "secret.txt"), "secret");
  const root: FileRoot = { id: "workspace", label: "Workspace", hostPath: ws, agentPath: "/workspace", mode: "rw" };
  return { base, ws, outside, root, fs: new FileService() };
}

describe("file service confinement", () => {
  it("deleting a folder removes symlinks inside it without touching their targets", async () => {
    const { ws, outside, root, fs } = setup();
    mkdirSync(join(ws, "dir"));
    symlinkSync(outside, join(ws, "dir", "link"));
    await fs.remove(root, "dir");
    expect(existsSync(join(ws, "dir"))).toBe(false);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  it("deleting a symlink removes only the link", async () => {
    const { ws, outside, root, fs } = setup();
    symlinkSync(outside, join(ws, "link"));
    await fs.remove(root, "link");
    expect(existsSync(join(outside, "secret.txt"))).toBe(true);
  });

  it("uploads never write through a planted symlink", async () => {
    const { base, ws, outside, root, fs } = setup();
    const src = join(base, "src");
    mkdirSync(src);
    writeFileSync(join(src, "secret.txt"), "overwritten?");
    // destination name already exists as a link to a file outside the root
    symlinkSync(join(outside, "secret.txt"), join(ws, "secret.txt"));
    await fs.upload(root, "", [join(src, "secret.txt")]);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  it("never silently keeps an older file of the same name", async () => {
    const { base, ws, root, fs } = setup();
    const src = join(base, "src");
    mkdirSync(src);
    writeFileSync(join(src, "notes.txt"), "v1");
    expect(await fs.upload(root, "", [join(src, "notes.txt")])).toEqual(["notes.txt"]);
    writeFileSync(join(src, "notes.txt"), "v2");
    expect(await fs.upload(root, "", [join(src, "notes.txt")])).toEqual(["notes-2.txt"]);
    expect(readFileSync(join(ws, "notes.txt"), "utf8")).toBe("v1");
    expect(readFileSync(join(ws, "notes-2.txt"), "utf8")).toBe("v2");
  });

  it("refuses to list or create folders through symlinks", async () => {
    const { ws, outside, root, fs } = setup();
    symlinkSync(outside, join(ws, "escape"));
    await expect(fs.list(root, "escape")).rejects.toThrow();
    await expect(fs.mkdir(root, "escape/new")).rejects.toThrow();
    expect(existsSync(join(outside, "new"))).toBe(false);
    await expect(fs.read(root, "../outside/secret.txt")).rejects.toThrow();
  });
});

import { describe, it, expect } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appearance, bindings, normalizePair, builtins } from "@shared/appearance";
import { fileReference, resolveReference, reportedEdits } from "@shared/review";
import { possibleSecret, promptSources } from "@shared/drafts";
import { aggregate } from "@shared/metrics";
import type { RenderItem } from "@shared/chat-model";
import type { AssistantMetric, FileRoot } from "@shared/types";
import { FileService } from "../../src/main/files/file-service";
import { checkout } from "../../src/main/files/checkout";
import { Stashes } from "../../src/main/sessions/stashes";
import { sessionPaths } from "../../src/main/sessions/layout";

describe("workspace review", () => {
  const root: FileRoot = { id: "workspace", label: "Workspace", hostPath: "", agentPath: "/workspace", mode: "rw" };
  const grant: FileRoot = { ...root, id: "g", agentPath: "/grants/library", mode: "ro" };
  it("decodes line links, rejects traversal and only resolves current grants", () => {
    expect(fileReference("/workspace/a%20b.md:20:4")).toEqual({ path: "/workspace/a b.md", line: 20 });
    expect(fileReference("./lib.ts#L16-L24")).toEqual({ path: "lib.ts", line: 16 });
    expect(fileReference("src/app.ts:4-6")).toEqual({ path: "src/app.ts", line: 4 });
    for (const x of ["../a", "a/%2e%2e/b", "https://example.com", "file:///tmp/x", "//server/file", "a%00b", "car-*.png", "car-%2A.png", "car-?.png"])
      expect(fileReference(x)).toBeUndefined();
    expect(resolveReference([root], "/workspace")).toEqual({ root, rel: "" });
    expect(resolveReference([root, grant], "/grants/library/")).toEqual({ root: grant, rel: "" });
    expect(resolveReference([root, grant], "/grants/library/foo")?.rel).toBe("foo");
    expect(resolveReference([root, grant], "/grants/library-2/foo")).toBeUndefined();
    expect(resolveReference([root], "/grants/library/foo")).toBeUndefined();
    expect(resolveReference([root, grant], "foo")?.root.id).toBe("workspace");
  });
  it("only offers exact, accessible files and directories in the current session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-links-"));
    try {
      const ws = { ...root, hostPath: join(dir, "ws") },
        library = { ...grant, hostPath: join(dir, "project") };
      const roots = [ws, library],
        files = new FileService();
      expect(await files.reference(roots, "/workspace")).toBeNull();
      expect(existsSync(ws.hostPath)).toBe(false);
      mkdirSync(join(ws.hostPath, "test"), { recursive: true });
      mkdirSync(library.hostPath);
      const source = join(library.hostPath, "a b.js");
      writeFileSync(source, "first\nsecond");
      symlinkSync(source, join(ws.hostPath, "copy.js"));
      symlinkSync(library.hostPath, join(ws.hostPath, "link"));
      for (const p of [
        "window.GAME",
        "0.45/0.45",
        "test/shot.js",
        "/workspace/copy.js",
        "link/a b.js",
        "/workspace/a b.js",
        "/grants/library/a b.js/",
        "/workspace//other",
      ]) {
        expect(await files.reference(roots, p), p).toBeNull();
      }
      expect(await files.reference(roots, "/workspace")).toMatchObject({ kind: "dir", rel: "", root: ws });
      expect(await files.reference(roots, "/workspace/test/")).toMatchObject({ kind: "dir", rel: "test" });
      expect(await files.reference(roots, "/grants/library/a%20b.js:2")).toMatchObject({ kind: "file", root: library, rel: "a b.js", line: 2 });
      expect(await files.reference([ws], "/grants/library/a%20b.js:2")).toBeNull();
      const single = { ...grant, hostPath: source, file: true };
      expect(await files.reference([single], single.agentPath)).toMatchObject({ kind: "file", root: single, rel: "" });
      expect(await files.reference([single], single.agentPath + "/child")).toBeNull();
      writeFileSync(join(ws.hostPath, "test", "shot.js"), "now exists");
      expect(await files.reference(roots, "test/shot.js")).toMatchObject({ kind: "file", root: ws });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("only returns raster data for user previews, including screenshots past the text limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-preview-"));
    try {
      const r = { ...root, hostPath: dir },
        files = new FileService();
      const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(600 * 1024)]);
      writeFileSync(join(dir, "screen.png"), png);
      expect(await files.read(r, "screen.png")).toEqual({ text: null, size: png.length, truncated: true, binary: true });
      expect((await files.read(r, "screen.png", { previewImages: true })).image).toBe("data:image/png;base64," + png.toString("base64"));
      writeFileSync(join(dir, "screen.png"), "plain text");
      expect(await files.read(r, "screen.png", { previewImages: true })).toMatchObject({ text: "plain text", binary: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("groups successful edits without reporting failed calls or shell changes", () => {
    const items = [
      { kind: "user" },
      {
        kind: "assistant",
        message: {
          content: ["write", "edit", "bash", "edit"].map((name, i) => ({
            name,
            id: "t" + i,
            type: "toolCall",
            arguments: { path: i === 3 ? "ok" : i === 0 ? "ok" : "skip" },
          })),
        },
        toolResults: { t0: {}, t1: { isError: true }, t2: {}, t3: {} },
      },
      { kind: "assistant", key: "done", message: { content: "Ready." } },
      { kind: "user" },
      { kind: "assistant", key: "next", message: { content: "Hello." } },
    ] as unknown as RenderItem[];
    expect(reportedEdits(items)).toEqual(new Map([["done", new Set(["ok"])]]));
  });
  it("reads git branch and tracked content without invoking project configuration", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pico-checkout-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
      git("init", "-q", "-b", "demo");
      const f = join(dir, "one");
      writeFileSync(f, "v1");
      git("add", "one");
      const service = new FileService(),
        r = { ...root, hostPath: dir };
      expect(await checkout(service, r)).toMatchObject({ branch: "demo", checked: 1, changed: [], partial: false });
      writeFileSync(f, "v2");
      expect((await checkout(service, r))?.changed).toEqual(["one"]);
      await expect(service.replaceText(r, "one", "overwrite", "v1", () => {})).rejects.toThrow("changed");
      await expect(service.replaceText({ ...r, mode: "ro" }, "one", "overwrite", "v2", () => {})).rejects.toThrow("writable");
      await expect(
        service.replaceText(r, "one", "overwrite", "v2", () => {
          throw Error("revoked");
        }),
      ).rejects.toThrow("revoked");
      expect(readFileSync(f, "utf8")).toBe("v2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("keeps stashes per session and removes saved copies on opt out", () => {
    const profile = mkdtempSync(join(tmpdir(), "pico-draft-"));
    try {
      const dir = sessionPaths(profile, "a").dir;
      mkdirSync(dir, { recursive: true });
      mkdirSync(sessionPaths(profile, "b").dir);
      const path = join(dir, "draft-stashes.json");
      const stashes = new Stashes();
      stashes.readOrSave(profile, "a", false, ["one"]);
      expect(existsSync(path)).toBe(false);
      stashes.setPersistent(profile, ["a", "b"], true);
      expect(new Stashes().readOrSave(profile, "a", true)).toEqual(["one"]);
      expect(stashes.readOrSave(profile, "b", true)).toEqual([]);
      expect(() => stashes.readOrSave(profile, "a", true, ["password=" + "x".repeat(12)])).toThrow("credentials");
      stashes.setPersistent(profile, ["a", "b"], false);
      expect(existsSync(path)).toBe(false);
      expect(stashes.readOrSave(profile, "a", false)).toEqual(["one"]);
      symlinkSync(join(profile, "sessions"), join(profile, "sessions", "bad"));
      expect(() => stashes.readOrSave(profile, "bad", true, ["text"])).toThrow();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });
  it("keeps selection boundaries and session reference names", () => {
    const draft = "Ask @[Other](pico://session/123) about @todo.md\n> [a.ts:4-5]\n> x\n> y\nReview";
    expect(promptSources(draft).map((x) => x.label)).toEqual(["Session · Other", "todo.md", "a.ts:4-5"]);
    expect(possibleSecret("Authorization: Bearer " + "x".repeat(12))).toBe(true);
    expect(possibleSecret(draft)).toBe(false);
  });
  it("keeps user themes and rejects invalid colors and colliding bindings", () => {
    const pair = { ...builtins[2]!, name: "Local" };
    expect(appearance({ custom: [pair], dark: "Local", light: "Missing" })).toMatchObject({ light: "Pico", dark: "Local", custom: [pair] });
    expect(normalizePair({ ...pair, dark: { canvas: "#ffffff", accent: "#ffffff" } })).toBeUndefined();
    expect(normalizePair({ ...pair, dark: { canvas: "#111111", accent: "url(foo)" } })).toBeUndefined();
    expect(bindings({ search: "Ctrl+J" })).toEqual({});
    expect(bindings({ search: "Ctrl+Shift+R" })).toEqual({});
    expect(bindings({ search: "Ctrl+Shift+K" })).toEqual({ search: "Ctrl+Shift+K" });
  });
  it("separates unpriced answers from configured zero prices", () => {
    const sample = { type: "assistant", usage: { input: 1, output: 2, cost: { total: 0 } }, priceKnown: true } as AssistantMetric;
    expect(aggregate([sample, { ...sample, priceKnown: false }, { ...sample, priceKnown: undefined }])).toMatchObject({ unpriced: 2, cost: 0 });
  });
});

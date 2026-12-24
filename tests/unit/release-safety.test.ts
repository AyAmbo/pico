import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { isBridgePolicy, toolDecision } from "@shared/policy";
import { matchingModels } from "@shared/slash";
import { copyPrivateFile, readCompleteFile } from "../../src/main/core/safe-fs";
import { PackageService } from "../../src/main/pi/packages";
import { sanitizeContainer } from "../../src/main/policy/policy-service";
import { newSessionMeta } from "../../src/main/sessions/session-store";
import { TranscriptTail, transcriptMetadata } from "../../src/main/sessions/transcript";
import picoBridge from "../../src/bridge/pico-bridge";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pico-safety-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("file safety", () => {
  it("copies a whole private snapshot and can replace the source itself", async () => {
    const dir = fixture();
    const file = join(dir, "input");
    const backup = join(dir, "backup");
    writeFileSync(file, "complete");
    writeFileSync(backup, "old");
    await copyPrivateFile(file, backup);
    await copyPrivateFile(backup, backup);
    expect(readFileSync(backup, "utf8")).toBe("complete");
    expect(statSync(backup).mode & 0o777).toBe(0o600);
    expect(() => readCompleteFile(file, 7)).toThrow(/too large/);
    expect(readCompleteFile(file, 8).toString()).toBe("complete");
  });
  it("leaves existing data intact on a refused source or a failed rename", async () => {
    const dir = fixture();
    const file = join(dir, "backup");
    writeFileSync(file, "original");
    symlinkSync(file, join(dir, "link"));
    await expect(copyPrivateFile(join(dir, "link"), file)).rejects.toThrow();
    await expect(copyPrivateFile(file, dir)).rejects.toThrow();
    expect(readFileSync(file, "utf8")).toBe("original");
    expect(readdirSync(dir).sort()).toEqual(["backup", "link"]);
  });
  it("rejects a sparse transcript above the fork limit before allocating a prefix", () => {
    const file = join(fixture(), "large.jsonl");
    writeFileSync(file, "");
    const limit = 512 * 1024 * 1024;
    truncateSync(file, limit + 1);
    expect(() => readCompleteFile(file, limit)).toThrow("too large");
  });
  it("removes managed extension copies only from a real parent", async () => {
    const dir = fixture();
    const base = join(dir, "agent", "local-packages");
    const target = join(base, "demo");
    mkdirSync(target, { recursive: true });
    const service = new PackageService({ pi: async () => ({ code: 0, stdout: "" }) } as never, { refresh: async () => {} } as never);
    const remove = (suffix: string) => service.remove(dir, "./local-packages/" + suffix, vi.fn());
    for (const name of [".", "..", "../local-packages/demo", "demo/", "demo/.."]) await remove(name);
    expect(existsSync(target)).toBe(true);
    await remove("demo");
    expect(existsSync(target)).toBe(false);
    const external = fixture();
    mkdirSync(join(external, "demo"));
    symlinkSync(join(external, "demo"), target);
    await expect(remove("demo")).rejects.toThrow();
    rmSync(base, { recursive: true });
    symlinkSync(external, base);
    await expect(remove("demo")).rejects.toThrow();
    expect(existsSync(join(external, "demo"))).toBe(true);
  });
});

it("reserves managed environment values and rejects malformed entries", () => {
  expect(
    sanitizeContainer({
      env: {
        PICO_STATE_DIR: "bad",
        PICO_POLICY_FILE: "bad",
        PI_CODING_AGENT_DIR: "bad",
        PI_SKIP_VERSION_CHECK: "0",
        PICO_SESSION_ID: "bad",
        OK: "yes",
        BAD: "a\0b",
      },
    }).env,
  ).toEqual({ OK: "yes" });
});

it("blocks tool calls when the bridge has no policy", async () => {
  let toolCall: (event: unknown, context: unknown) => Promise<unknown>;
  picoBridge({
    on: (event: string, handler: typeof toolCall) => {
      if (event === "tool_call") toolCall = handler;
    },
    registerCommand: vi.fn(),
  } as never);
  for (const name of ["read", "bash", "custom_tool"]) {
    await expect(toolCall!({ toolName: name, input: { path: "file" } }, { cwd: "/workspace", hasUI: false })).resolves.toMatchObject({ block: true });
  }
});

it("keeps the requested provider for partial matches and exposes ambiguity", () => {
  const models = [
    { provider: "remote", id: "small" },
    { provider: "local", id: "small-v2" },
    { provider: "local", id: "org/large" },
    { provider: "another", id: "small" },
  ];
  expect(matchingModels(models, "local/small")).toEqual([models[1]]);
  expect(matchingModels(models, "missing/small")).toEqual([]);
  expect(matchingModels(models, "local/")).toEqual([]);
  expect(matchingModels(models, "local/org/large")).toEqual([models[2]]);
  expect(matchingModels(models, "small")).toEqual([models[0], models[3]]);
});

it("separates multi-batch historical names from a live rename", () => {
  const file = join(fixture(), "session.jsonl");
  const row = (name: string) => JSON.stringify({ type: "session_info", id: name, name }) + "\n";
  writeFileSync(file, row("old"));
  // A sparse oversized line forces another pass without loading a giant JSON value.
  truncateSync(file, 64 * 1024 * 1024 + 1);
  appendFileSync(file, "\n" + row("later"));
  let meta = { ...newSessionMeta("s", "container", "Manual"), updatedAt: "original" };
  const tail = new TranscriptTail(file, (entries, _reset, replay) => {
    meta = transcriptMetadata(meta, entries, replay);
  });
  onTestFinished(() => tail.dispose());
  tail.check();
  expect(tail.catchingUp).toBe(true);
  appendFileSync(file, row("live"));
  tail.check();
  expect(meta).toMatchObject({ title: "Manual", updatedAt: "original" });
  tail.check();
  expect(meta.title).toBe("live");
  expect(meta.updatedAt).not.toBe("original");
});

it("requires a complete policy and explicit decisions even for inherited property names", () => {
  const doc = { version: 1, tools: { "*": "deny" as const }, paths: [], denyPaths: [], disabledSkills: [], updatedAt: "now" };
  expect(isBridgePolicy(doc)).toBe(true);
  expect(isBridgePolicy({ ...doc, tools: {} })).toBe(false);
  expect(isBridgePolicy({ ...doc, paths: [{ path: "/workspace", mode: "bad" }] })).toBe(false);
  expect(toolDecision(doc, "constructor")).toBe("deny");
});

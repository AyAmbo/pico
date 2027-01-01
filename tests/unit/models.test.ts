import { execFile } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatted, modelEndpoints, parseModels, parseObject, redacted, validateLimits, withoutSecrets, type ProbeRequest } from "@shared/model-config";
import type { Podman } from "../../src/main/container/podman";
import { ModelFiles } from "../../src/main/pi/model-config";
import { readCompaction, saveCompaction } from "../../src/main/pi/agent-settings";
import { prepareHostAgentDir, prepareHostToolingDir, withProfileSettingsLock } from "../../src/main/pi/credentials";
import { probeInput, probeModels, PROBE_PROGRAM } from "../../src/main/pi/model-probe";
import { ProviderService } from "../../src/main/pi/providers";
import type { Sandbox } from "../../src/main/pi/sandbox";
import { changeRow, copySettings, differences, modelRows, type Inventory } from "../../src/renderer/features/providers/editor";

const url = "http://example.test/v1";
const model = {
  id: "small",
  name: "Test",
  contextWindow: 162144,
  maxTokens: 32768,
  input: ["text"],
  reasoning: false,
  thinkingLevelMap: { max: null },
  cost: { input: 0.003, output: 0.04, cacheRead: 0, cacheWrite: 0.001 },
};
const provider = {
  baseUrl: url,
  apiKey: "example-secret",
  headers: { private: "example-secret" },
  compat: { sendSessionAffinityHeaders: true },
  models: [model],
};
const file = formatted({ providers: { demo: provider }, future: { fields: [0, null, false] } });
const selected = { provider: "demo", model: "small" };
let dir: string, models: string, settings: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pico-models-"));
  mkdirSync(join(dir, "agent"));
  models = join(dir, "agent", "models.json");
  settings = join(dir, "agent", "settings.json");
  writeFileSync(models, file);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
describe("profile compaction", () => {
  const defaults = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
  it("uses pi's defaults without creating files or reading models.json", () => {
    writeFileSync(models, "{");
    expect(readCompaction(dir)).toEqual({ settings: defaults, hasOverrides: false });
    expect(statSync(settings, { throwIfNoEntry: false })).toBeUndefined();
    saveCompaction(dir, { ...defaults, enabled: false, reserveTokens: 0 });
    expect(readCompaction(dir).settings).toEqual({ ...defaults, enabled: false, reserveTokens: 0 });
    expect(statSync(settings).mode & 0o777).toBe(0o600);
  });
  it("preserves unrelated settings and per-model budgets, exposing only the three controls", () => {
    const overrides = { "demo/small": { reserveTokens: 512 } };
    const profile = { private: "example-secret", defaultModel: "small", compaction: { reserveTokens: 123, future: true, modelOverrides: overrides } };
    writeFileSync(settings, formatted(profile));
    expect(readCompaction(dir)).toEqual({ settings: { ...defaults, reserveTokens: 123 }, hasOverrides: true });
    const next = { ...defaults, keepRecentTokens: 0 };
    const extra = { ...next, future: false, modelOverrides: {}, private: "ignored" };
    expect(saveCompaction(dir, extra)).toEqual(next);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ ...profile, compaction: { ...profile.compaction, ...next } });
  });
  it("rejects malformed or unsafe settings without overwriting them", () => {
    for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => saveCompaction(dir, { ...defaults, reserveTokens: value })).toThrow();
      expect(() => saveCompaction(dir, { ...defaults, keepRecentTokens: value })).toThrow();
    }
    for (const text of ['{"compaction":42}', '{"private":example-secret']) {
      writeFileSync(settings, text);
      expect(() => readCompaction(dir)).toThrow();
      expect(() => saveCompaction(dir, defaults)).toThrow();
      expect(readFileSync(settings, "utf8")).toBe(text);
    }
    rmSync(settings);
    symlinkSync(models, settings);
    expect(() => saveCompaction(dir, defaults)).toThrow();
    expect(readFileSync(models, "utf8")).toBe(file);
  });
  it("waits for pi's settings symlink lock and merges the latest host preferences", async () => {
    writeFileSync(settings, "{}");
    const host = await prepareHostAgentDir(dir);
    const alias = join(host, "settings.json");
    mkdirSync(alias + ".lock");
    const saving = withProfileSettingsLock(dir, () => saveCompaction(dir, defaults));
    writeFileSync(alias, formatted({ defaultThinkingLevel: "low" }));
    rmdirSync(alias + ".lock");
    await saving;
    expect(JSON.parse(readFileSync(alias, "utf8"))).toEqual({ defaultThinkingLevel: "low", compaction: defaults });
    for (const file of [alias, settings]) expect(statSync(file + ".lock", { throwIfNoEntry: false })).toBeUndefined();
  });
  it("never mirrors transient settings locks and repairs old lock links without removing a writer's directory", async () => {
    writeFileSync(settings, "{}");
    const lock = settings + ".lock";
    mkdirSync(lock);
    const host = await prepareHostAgentDir(dir);
    const alias = join(host, "settings.json.lock");
    const tooling = await prepareHostToolingDir(dir);
    for (const file of [alias, join(tooling, "settings.json.lock")]) expect(lstatSync(file, { throwIfNoEntry: false })).toBeUndefined();
    symlinkSync("../agent/settings.json.lock", alias);
    await prepareHostAgentDir(dir);
    expect(lstatSync(alias, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(lock).isDirectory()).toBe(true);
    rmdirSync(lock);
    symlinkSync("../agent/settings.json.lock", alias);
    for (const enabled of [false, true]) {
      await withProfileSettingsLock(dir, () => saveCompaction(dir, { ...defaults, enabled }));
      expect(readCompaction(dir).settings.enabled).toBe(enabled);
      expect(lstatSync(alias, { throwIfNoEntry: false })).toBeUndefined();
    }
  });
  it("applies profile defaults if a host session created its own settings before the profile had any", async () => {
    const host = await prepareHostAgentDir(dir);
    const local = join(host, "settings.json");
    writeFileSync(local, formatted({ defaultThinkingLevel: "low" }));
    saveCompaction(dir, { ...defaults, enabled: false });
    await prepareHostAgentDir(dir);
    expect(JSON.parse(readFileSync(local, "utf8"))).toEqual({ defaultThinkingLevel: "low", compaction: { ...defaults, enabled: false } });
  });
});

describe("models.json", () => {
  it("rejects ambiguous JSON and duplicate IDs within one model type", () => {
    expect(() => parseObject('{"providers":{"a":{},"\\u0061":{}}}')).toThrow(/Duplicate/);
    const same = (type: string) => formatted({ providers: { p: { models: [model, { ...model, type }] } } });
    expect(() => parseModels(same("chat"))).toThrow(/duplicate chat/);
    expect(parseModels(same("image")).providers.p!.models).toHaveLength(2);
    expect(() => parseObject('{"x":1e999}')).toThrow(/range/);
    expect(() => parseObject('{"apiKey":sample-secret}')).toThrow(/^Invalid JSON(?!.*sample-secret)/);
    expect(() => parseObject('{"x":' + "[".repeat(65) + "]".repeat(65) + "}")).toThrow(/nested/);
  });
  it("validates limits on models and overrides, preserving unusual valid prices", () => {
    validateLimits(parseModels(file));
    for (const key of ["modelOverrides", "imageModelOverrides", "classifierModelOverrides"]) {
      const check = (v: unknown) => validateLimits(parseModels(formatted({ providers: { p: { [key]: { test: v } } } })));
      expect(() => check({ cost: { tiers: [{ output: -1 }] } })).toThrow(/price/);
      expect(() => check({ contextWindow: 0 })).toThrow(/positive/);
      expect(() => check({ maxTokens: 2.5 })).toThrow(/whole/);
    }
  });
  it("uses the active schema, with a fallback for older pi runtimes", () => {
    let runtime: string | null = null;
    const files = new ModelFiles(() => runtime);
    expect(files.snapshot(dir).schema).toBe(false);
    mkdirSync(join(dir, "schemas"));
    writeFileSync(join(dir, "schemas", "models.schema.json"), formatted({ type: "object", properties: { extra: { type: "integer" } } }));
    runtime = dir;
    expect(files.snapshot(dir).schema).toBe(true);
    expect(() =>
      files.save(dir, files.snapshot(dir).revision, { text: formatted({ ...parseModels(file), extra: "example-secret" }), defaultModel: null }),
    ).toThrow(/^Pi schema(?!.*example-secret)/);
    expect(readFileSync(models, "utf8")).toBe(file);
  });
  it("preserves unrelated settings, exact values and one private recovery point", () => {
    const files = new ModelFiles(() => null);
    const initial = files.snapshot(dir);
    writeFileSync(settings, formatted({ defaultThinkingLevel: "high" }));
    const next = parseModels(file);
    next.providers.demo!.models![0]!.contextWindow = 262144;
    files.save(dir, initial.revision, { text: formatted(next), defaultModel: selected });
    expect(parseModels(readFileSync(models, "utf8"))).toEqual(next);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ defaultThinkingLevel: "high", defaultProvider: "demo", defaultModel: "small" });
    for (const path of [models, settings, join(dir, "models.previous.json")]) expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(files.previous(dir)).toEqual({ text: file, defaultModel: null });
    const rev = files.snapshot(dir).revision;
    files.save(dir, rev, files.previous(dir));
    expect(files.snapshot(dir)).toMatchObject({ text: file, defaultModel: null });
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({ defaultThinkingLevel: "high" });
    writeFileSync(models, "bad JSON");
    files.save(dir, files.snapshot(dir).revision, { text: file, defaultModel: null });
    expect(files.previous(dir).text).toBe(formatted(next));
  });
  it("rejects stale drafts after an external edit to either file", () => {
    const files = new ModelFiles(() => null);
    const change = { text: file, defaultModel: selected };
    const rev = files.snapshot(dir).revision;
    writeFileSync(settings, formatted({ defaultModel: "other" }));
    expect(() => files.save(dir, rev, change)).toThrow(/outside/);
    const second = files.snapshot(dir);
    writeFileSync(models, "{}");
    expect(() => files.save(dir, second.revision, change)).toThrow(/outside/);
    expect(readFileSync(models, "utf8")).toBe("{}");
  });
  it("does not follow model or backup symlinks", () => {
    const files = new ModelFiles(() => null);
    symlinkSync(models, join(dir, "models.previous.json"));
    expect(() => files.previous(dir)).toThrow();
    rmSync(models);
    writeFileSync(settings, file);
    symlinkSync(settings, models);
    expect(() => files.snapshot(dir)).toThrow();
  });
  it("ignores rounded CLI labels and finds individual model endpoints for network policy", async () => {
    const pi = async () => ({
      code: 0,
      stdout: "Provider  Model  Context  Max-out  Thinking  Images\ndemo  small  162.1K  32.8K  no  no\nother  large  256K  8K  yes  yes\n",
    });
    const service = new ProviderService({ pi } as unknown as Sandbox);
    const rows = await service.models(dir);
    expect(rows[0]).toMatchObject({ contextWindow: 162144, maxTokens: 32768 });
    expect(rows[1]!.contextWindow).toBeUndefined();
    expect(modelEndpoints({ providers: { demo: { baseUrl: url, models: [{ baseUrl: "https://other.test" }, null] } } })).toEqual([url, "https://other.test"]);
  });
});
describe("provider drafts", () => {
  it("redacts nested credentials and copies settings without secrets", () => {
    const source = {
      ...provider,
      models: [{ ...model, headers: { password: "example-secret" }, baseUrl: "https://name:example-secret@example.test/?k=example-secret" }],
    };
    for (const value of [redacted(source), withoutSecrets(source), differences({}, source, "demo")]) expect(formatted(value)).not.toContain("example-secret");
    expect(withoutSecrets(source)).toMatchObject({ compat: { sendSessionAffinityHeaders: true } });
    expect(source.apiKey).toBe("example-secret");
  });
  it("only copies checked fields and separates overrides by type", () => {
    const p = { ...provider, models: [model, { ...model, id: "other", reasoning: true, cost: { ...model.cost, input: 0.03 } }] };
    const rows = modelRows("demo", p);
    const result = copySettings(p, [rows[1]!], rows[0]!, ["reasoning"]);
    expect(result.models![1]).toMatchObject({ reasoning: false, cost: { input: 0.03 } });
    expect(p.models[1]!.reasoning).toBe(true);
    const inv: Inventory = { providers: [], available: [], catalog: [{ ...model, provider: "demo", type: "image" }] };
    const image = modelRows("demo", p, inv).at(-1)!;
    const next = changeRow(p, image, { name: "Image" });
    expect(next).toEqual({ ...p, imageModelOverrides: { small: { name: "Image" } } });
    expect(changeRow(next, image)).toEqual(p);
    expect(modelRows("demo", {}, { ...inv, available: [{ ...model, provider: "demo" }] }, p)).toHaveLength(1);
  });
});
describe("model discovery", () => {
  const req: ProbeRequest = { profileId: "p1", sessionId: "s1", provider: "demo", useStoredKey: false, connection: provider };
  it("only sends opted-in literal credentials and refuses ambiguous destinations", () => {
    expect(JSON.parse(probeInput(req))).toEqual({ url: url + "/models", headers: {} });
    const auth = { ...req, useStoredKey: true };
    expect(JSON.parse(probeInput(auth, "stored")).headers.authorization).toBe("Bearer stored");
    for (const apiKey of ["!echo unsafe", "$API_KEY"]) expect(() => probeInput({ ...auth, connection: { ...provider, apiKey } })).toThrow(/commands/);
    for (const baseUrl of ["file:///tmp", "https://example.test/?apiKey=x", "http://user:pass@example.test"])
      expect(() => probeInput({ ...auth, connection: { baseUrl } })).toThrow();
  });
  it("checks ownership and uses only the running worker, with credentials on stdin", async () => {
    const worker = { name: "session", helperImage: "trusted-helper", user: "1000", persistent: false };
    const state = { id: "container", state: "running", owner: "foreign" };
    const exec = vi.fn(async (_args: string[], _o: { input: string }) => ({
      code: 0,
      stdout: JSON.stringify({ status: 200, listed: true, models: ["one", "one", 2, "two\n"] }),
    }));
    const podman = { state: async () => state, exec } as unknown as Podman;
    const run = () => probeModels(podman, "mine", worker, { ...req, useStoredKey: true }, dir);
    await expect(run()).rejects.toThrow(/running/);
    expect(exec).not.toHaveBeenCalled();
    state.owner = "mine";
    await expect(run()).resolves.toEqual({ status: 200, listed: true, models: ["one"] });
    const [args, opts] = exec.mock.calls[0]!;
    expect(args).toContain("container:container");
    expect(args).toContain("trusted-helper");
    expect(args[0]).toBe("run");
    expect(args.join(" ")).not.toContain("example-secret");
    expect(opts.input).toContain("example-secret");
  });
  it("handles OpenAI and Google lists without following redirects", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/redirect/models") return res.writeHead(302, { Location: "/models" }).end();
      res.end(JSON.stringify({ data: [{ id: "one" }, { name: "models/two" }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
      const run = (path: string) =>
        new Promise((resolve, reject) => {
          const child = execFile(process.execPath, ["-e", PROBE_PROGRAM], (err, out) => (err ? reject(err) : resolve(JSON.parse(out))));
          child.stdin!.end(JSON.stringify({ url: url + path, headers: {} }));
        });
      await expect(run("/models")).resolves.toMatchObject({ models: ["one", "two"] });
      await expect(run("/redirect/models")).resolves.toMatchObject({ status: 302, models: [] });
    } finally {
      server.close();
    }
  });
});

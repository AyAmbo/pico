import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, symlinkSync } from "node:fs";
import { it, expect, vi, onTestFinished } from "vitest";
import { resolveDataRoot } from "../../src/main/app/paths";
import { ProfileService } from "../../src/main/profiles/profile-service";
import { ResourceService } from "../../src/main/pi/resources";
import { searchTranscript, TranscriptHistory } from "../../src/main/sessions/transcript";
import { ContainerRuntime } from "../../src/main/container/runtime";
import type { LaunchPlan } from "../../src/main/sessions/launch";
import { Podman } from "../../src/main/container/podman";
import { KNOWN_PROVIDERS } from "../../src/main/pi/providers";
import { PROVIDER_HOSTS } from "../../src/main/container/network";
import { PackageService } from "../../src/main/pi/packages";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pico-verify-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

it("preserves unreadable profile metadata", () => {
  const dir = join(fixture(), "profiles"),
    file = join(dir, "test", "profile.json");
  mkdirSync(join(dir, "test", "agent"), { recursive: true });
  writeFileSync(file, '{"id":"abc');
  const service = new ProfileService(dir, () => {});
  expect(service.list()).toHaveLength(0);
  expect(service.unavailable).toEqual(["test"]);
  expect(readFileSync(file, "utf8")).toBe('{"id":"abc');
  writeFileSync(file, JSON.stringify({ id: "abc" }));
  expect(service.refresh()[0]?.id).toBe("abc");
  writeFileSync(file, "{");
  mkdirSync(join(dir, "other"));
  writeFileSync(join(dir, "other/profile.json"), JSON.stringify({ id: "abc" }));
  expect(service.refresh()[0]?.id).not.toBe("abc");
  writeFileSync(file, JSON.stringify({ id: "abc" }));
  expect(service.refresh().find((p) => p.folder === "test")?.id).toBe("abc");
  expect(service.unavailable).toEqual([]);
});

it("uses the same physical data directory for a symlink", () => {
  const root = fixture();
  mkdirSync(join(root, "data"));
  symlinkSync(join(root, "data"), join(root, "alias"));
  vi.stubEnv("PICO_DATA_DIR", join(root, "alias"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect(resolveDataRoot({ isPackaged: false, appPath: root, execPath: root }).dir).toBe(join(root, "data"));
});

it("requires consent before replacing an older worker and checks cancellation after consent", async () => {
  const podman = new Podman();
  vi.spyOn(podman, "state").mockResolvedValue({ owner: "owner", image: "old", state: "exited", hash: "old", id: "id" });
  const exec = vi.spyOn(podman, "exec");
  const plan = { containerName: "test", legacyModels: {}, configHash: "new", runArgs: ["new"] } as LaunchPlan;
  let current = true;
  const confirm = vi.fn(async () => false);
  const runtime = new ContainerRuntime(podman, "owner", undefined, undefined, confirm);
  await expect(runtime.ensure(plan)).rejects.toThrow(/kept/);
  expect(confirm).toHaveBeenCalledOnce();
  confirm.mockImplementationOnce(async () => {
    current = false;
    return true;
  });
  await expect(runtime.ensure(plan, undefined, () => current)).rejects.toThrow(/cancelled/);
  expect(exec).not.toHaveBeenCalled();
});

it("searches visible message text across chunks, excluding internal keys and images", async () => {
  const file = join(fixture(), "history.jsonl");
  const row = {
    id: "a",
    parentId: null,
    type: "message",
    message: {
      role: "user",
      content: [
        { type: "image", mimeType: "image/png", data: "abcdef".repeat(90000) },
        { type: "text", text: "A new question" },
      ],
    },
  };
  writeFileSync(file, JSON.stringify(row) + "\n");
  expect(await searchTranscript(file, "question")).toContain("new question");
  for (const q of ["parentId", "abcdef", "image/png"]) expect(await searchTranscript(file, q)).toBeNull();
});

it("maps every built-in provider for LAN exceptions", () => {
  for (const p of KNOWN_PROVIDERS) expect(PROVIDER_HOSTS[p.id]?.length).toBeGreaterThan(0);
});

it("filters pins, downgrades and incompatible npm updates", async () => {
  const list = ["a@1.2.3", "b@^1.0.0", "c", "@test/d@~1.2.0"].map((spec, i) => ({
    name: ["a", "b", "c", "@test/d"][i],
    source: "npm:" + spec,
    installedVersion: "1.2.3",
  }));
  const packages = new PackageService({ helper: async () => list } as never, {} as never);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.endsWith("/latest") ? { version: "1.0.0" } : { versions: url.includes("test") ? { "1.2.4": {}, "2.0.0": {} } : { "2.0.0": {} } }),
    })),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const results = await packages.list("/tmp", true);
  expect(results.map((x) => x.latestVersion)).toEqual([undefined, undefined, undefined, "1.2.4"]);
  expect(results[0]?.pinned).toBe(true);
});

it("waits for one fresh scan of all moved resources before the first launch", async () => {
  const dir = fixture();
  const entry = (path: string) => ({ path, source: "local", enabled: true, name: "example", baseDir: null });
  const old = [entry(join(dir, "original/agent/example.ts"))];
  writeFileSync(join(dir, "resources.json"), JSON.stringify({ extensions: old, skills: old, prompts: old, scannedAt: "2026-12-01" }));
  const helper = vi.fn(async () => ({
    extensions: [entry("/pico/agent/extensions/example.ts")],
    skills: [entry("/pico/agent/skills/example/SKILL.md")],
    prompts: [entry("/pico/agent/prompts/example.md")],
    installFailures: [],
  }));
  const resources = new ResourceService({ helper } as never);
  const a = resources.forLaunch(dir);
  const b = resources.forLaunch(dir);
  expect(a).toBe(b);
  const result = await b;
  expect(helper).toHaveBeenCalledOnce();
  for (const name of ["extensions", "skills", "prompts"] as const) {
    expect(result[name]).toHaveLength(1);
    expect(result[name][0]?.path).toContain(join(dir, "agent", name));
    expect(result[name][0]?.enabledInPi).toBe(true);
  }
});

it("resumes a suspended history without repeating entries and discards it on eviction", () => {
  const file = join(fixture(), "history.jsonl");
  const row = JSON.stringify({ type: "message", id: "a", parentId: null, message: { role: "user", content: "hello" } }) + "\n";
  writeFileSync(file, row);
  const history = new TranscriptHistory(vi.fn());
  onTestFinished(() => history.release());
  history.select(file);
  history.tail?.start();
  const token = history.version;
  expect(history.entries.map((e) => e.id)).toEqual(["a"]);
  history.tail?.suspend();
  history.tail?.start();
  expect(history.version).toBe(token);
  history.release();
  expect(history.tail).toBeNull();
  expect(history.entries).toHaveLength(0);
  expect(history.version).toBeGreaterThan(token);
});

it("rechecks Stop between the ownership lookup and the removal request", async () => {
  const podman = new Podman();
  const worker = { owner: "owner", image: "old", state: "exited" as const, hash: "old", id: "id" };
  let current = true;
  vi.spyOn(podman, "state")
    .mockResolvedValueOnce(worker)
    .mockImplementationOnce(async () => {
      current = false;
      return worker;
    });
  const exec = vi.spyOn(podman, "exec");
  const runtime = new ContainerRuntime(podman, "owner", undefined, undefined, async () => true);
  const plan = { containerName: "test", legacyModels: {}, configHash: "new", runArgs: ["new"] } as LaunchPlan;
  await expect(runtime.ensure(plan, undefined, () => current)).rejects.toThrow(/cancelled/);
  expect(exec).not.toHaveBeenCalled();
});

it("inspects identity and limits together, then verifies a changed limit on the same ID", async () => {
  const podman = new Podman();
  const runtime = new ContainerRuntime(podman, "owner");
  const plan = { containerName: "worker", configHash: "hash", limits: { cpus: 1, memoryMb: null, pidsLimit: 200 }, runArgs: [] } as unknown as LaunchPlan;
  const calls: string[][] = [];
  let quota = 100000;
  vi.spyOn(podman, "exec").mockImplementation(async (args) => {
    calls.push(args);
    const limits = "100000 " + quota + " 0 200";
    if (args[0] === "update") quota = 100000;
    const stdout = args[0] !== "inspect" ? "" : "running|hash|base|owner|id||pasta|" + limits;
    return { code: 0, stdout, stderr: "", timedOut: false };
  });
  vi.spyOn(podman, "waitReady").mockResolvedValue(true);
  await runtime.ensure(plan);
  expect(calls.map((c) => c[0])).toEqual(["inspect"]);
  expect(calls[0]?.join(" ")).toContain("CpuQuota");
  calls.length = 0;
  quota = 50000;
  await runtime.ensure(plan);
  expect(calls.map((c) => [c[0], c.at(-1)])).toEqual([
    ["inspect", "worker"],
    ["update", "id"],
    ["inspect", "id"],
  ]);
});

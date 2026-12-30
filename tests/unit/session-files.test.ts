import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { defaultPolicy } from "@shared/policy";
import { PICO_DEFAULTS } from "@shared/collaboration";
import { signCollaboration } from "../../src/main/policy/grant-approval";
import type { ProfileResources, ResourceEntry } from "../../src/main/pi/resources";
import { ensureSessionDirs, sessionPaths } from "../../src/main/sessions/layout";
import { agentView, prepareSessionFiles, sessionResources } from "../../src/main/sessions/session-files";
import { providerConfig } from "../../src/main/sessions/model-service";
import { CollaborationStore } from "../../src/main/sessions/collaboration-store";
import { SessionStore, newSessionMeta } from "../../src/main/sessions/session-store";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pico-session-view-"));
  vi.stubEnv("XDG_CONFIG_HOME", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("copies package dependencies, never the full installation or inactive package skills", async () => {
  const paths = sessionPaths(dir, "example");
  ensureSessionDirs(paths);
  const agent = join(dir, "agent");
  function file(path: string, text = "sample") {
    const full = join(agent, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    return full;
  }
  const entry = (id: string, path: string, source = "npm:" + id): ResourceEntry => ({
    id,
    label: id,
    name: id,
    path: file(path),
    source,
    enabledInPi: true,
    origin: "package",
    baseDir: null,
  });
  const npm = "npm/node_modules/";
  const resources: ProfileResources = {
    extensions: [entry("enabled", npm + "enabled/index.js"), entry("hidden", npm + "hidden/index.js")],
    skills: [entry("docs", npm + "hidden/skills/docs/SKILL.md", "npm:hidden"), entry("off", npm + "enabled/skills/off/SKILL.md", "npm:enabled")],
    prompts: [entry("prompt", npm + "hidden/prompts/demo.md", "npm:hidden")],
    installFailures: [],
    scannedAt: null,
  };
  file(npm + "enabled/package.json", JSON.stringify({ dependencies: { required: "1" } }));
  file(npm + "required/index.js");
  file(npm + "other/index.js");
  file(npm + "enabled/.env");
  file(npm + "enabled/skills/off/other.txt");
  const config = file("models.json", "{}");
  symlinkSync(config, join(agent, npm, "enabled/link"));
  file("credentials/auth.json", "{}");
  const policy = defaultPolicy();
  policy.extensions.hidden = false;
  policy.skills.off = false;
  expect(sessionResources(resources, policy).skills).toHaveLength(0);
  await prepareSessionFiles(paths, agent, resources, policy);
  const has = (p: string) => existsSync(join(agentView(paths), p));
  expect(has(npm + "enabled/index.js")).toBe(true);
  expect(has(npm + "required/index.js")).toBe(true);
  for (const p of ["models.json", "credentials", npm + "other", npm + "hidden", npm + "enabled/.env", npm + "enabled/link", npm + "enabled/skills/off"])
    expect(has(p), p).toBe(false);
  policy.extensions.hidden = true;
  policy.extensions.enabled = false;
  await prepareSessionFiles(paths, agent, resources, policy);
  expect(has(npm + "hidden/skills/docs/SKILL.md")).toBe(true);
  expect(has(npm + "enabled")).toBe(false);
  expect(has(npm + "required")).toBe(false);
});

it("keeps credential variables with the provider and excludes process controls", () => {
  expect(JSON.parse(providerConfig(dir, {}).config)).toEqual({ providers: {} });
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({ providers: { fixture: { apiKey: "$APP_TOKEN", headers: { Header: "Bearer $SPECIAL", Ignore: "$NODE_OPTIONS" } } } }),
  );
  const config = providerConfig(dir, { OPENAI_API_KEY: "fixture", APP_TOKEN: "placeholder", SPECIAL: "synthetic", NODE_OPTIONS: "sample", OTHER: "unused" });
  expect(config.variables).toEqual({ OPENAI_API_KEY: "fixture", APP_TOKEN: "placeholder", SPECIAL: "synthetic" });
});
it("requires machine approval for extra models even after an import or a manual change", () => {
  const store = new SessionStore(dir);
  const m = newSessionMeta("test", "container");
  m.modelPrimary = "a/b";
  m.modelAccess = { mode: "selected", additional: ["a/c"] };
  store.save(m);
  expect(store.get("test")?.modelAccess).toEqual(m.modelAccess);
  const path = sessionPaths(dir, "test").meta;
  const changed = JSON.parse(readFileSync(path, "utf8"));
  changed.modelAccess.mode = "all";
  writeFileSync(path, JSON.stringify(changed));
  expect(store.get("test")?.modelAccess).toBeUndefined();
  expect(store.get("test")?.modelPrimary).toBeUndefined();
});
it("keeps old inactive notes paused and active notes independent of guidance", () => {
  const { instructionsPaused, shareInstructions, basePrompt, ...old } = PICO_DEFAULTS;
  const data = {
    profileId: "p",
    groups: [],
    defaults: { ...old, instructions: "Dormant", guide: false },
    overrides: { a: { guide: true, instructions: "Active" } },
    audit: [],
  };
  writeFileSync(join(dir, "collaboration.json"), JSON.stringify({ data, signature: signCollaboration("p", data) }));
  const store = new CollaborationStore(dir, "p");
  expect(store.settings("b").instructionsPaused).toBe(true);
  expect(store.settings("a").instructionsPaused).toBe(false);
  const instructions = "x".repeat(9000);
  store.edit({ kind: "policy", sessionId: "a", patch: { guide: false, disabled: true, instructions } });
  expect(new CollaborationStore(dir, "p").settings("a")).toMatchObject({ instructions, guide: false, disabled: true, instructionsPaused: false });
});

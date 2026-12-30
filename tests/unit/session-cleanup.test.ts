import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { cleanupSettings, DEFAULT_CLEANUP, type CleanupSettings } from "@shared/cleanup";
import { SettingsStore } from "../../src/main/app/settings";
import { profileModels } from "../../src/main/sessions/model-selection";
import { Podman, type PodmanContainer, type PodmanState } from "../../src/main/container/podman";
import { ContainerRuntime } from "../../src/main/container/runtime";
import { containerName, networkName } from "../../src/main/sessions/launch";
import { newSessionMeta, SessionStore } from "../../src/main/sessions/session-store";
import { SessionService, type SessionServiceDeps } from "../../src/main/sessions/session-service";

const HOUR = 3600000;
const DAY = 24 * HOUR;
const both = { ...DEFAULT_CLEANUP, autoArchive: true, autoDelete: true };
const profile = { id: "profile", folder: "profile", createdAt: "", name: "Profile", color: "" };
const owner = "installation";
const worker = containerName(owner, profile.id, "old");

function fixtureDir() {
  const dir = mkdtempSync(join(tmpdir(), "pico-cleanup-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function row(name = worker, state: PodmanContainer["state"] = "exited"): PodmanContainer {
  const labels: Record<string, string> = { "pico.root": owner, "pico.profile": profile.id, "pico.session": "old" };
  if (name === networkName(worker)) labels["pico.network-for"] = worker;
  return { name, id: name + "-id", state, labels, createdAt: 0, startedAt: 0, image: "", publishedPorts: [] };
}

async function setup(options: CleanupSettings = both) {
  vi.useFakeTimers();
  const dir = fixtureDir();
  const store = new SessionStore(dir);
  const old = new Date(Date.now() - 15 * DAY).toISOString();
  const meta = store.save({ ...newSessionMeta("old", "container"), updatedAt: old, createdAt: old });
  const podman = new Podman();
  const list = vi.spyOn(podman, "listContainers").mockResolvedValue([row()]);
  const stopped: PodmanState = { state: "exited", id: row().id, owner, stoppedAt: Date.parse(old) };
  const state = vi.spyOn(podman, "state").mockImplementation(async (name) => (name === worker ? stopped : { state: "missing" }));
  const exec = vi.spyOn(podman, "exec").mockResolvedValue({ code: 0, stdout: "", stderr: "", timedOut: false });
  const settings = { cleanupByProfile: { profile: options } };
  const sessions = new SessionService({
    ownerTag: owner,
    settings: () => settings,
    emit: vi.fn(),
    offlineModels: () => profileModels([], { providers: {} }, {}),
    resources: { refresh: async () => {} },
    sessionsChanged: vi.fn(),
    policy: { containerEffective: () => ({ idleStopMinutes: 0 }) },
    podman,
    containers: new ContainerRuntime(podman, owner),
  } as unknown as SessionServiceDeps);
  onTestFinished(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  await sessions.setProfile(profile, dir);
  return { sessions, store, dir, meta, settings, list, state, exec, stopped };
}

describe("optional session cleanup", () => {
  it("uses on-demand startup on upgrade and saves the opt-in locally", () => {
    const path = join(fixtureDir(), "app.json");
    for (const previous of [{}, { sessionStartup: "unexpected" }]) {
      writeFileSync(path, JSON.stringify(previous));
      expect(new SettingsStore(path).get().sessionStartup).toBe("on-demand");
    }
    new SettingsStore(path).update({ sessionStartup: "on-open" });
    expect(new SettingsStore(path).get().sessionStartup).toBe("on-open");
  });

  it("protects the open view without resetting either cutoff when the user leaves", async () => {
    const { sessions, store, meta, exec } = await setup();
    const c = sessions.controller("old");
    c.open();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.get("old")?.archived).toBe(false);
    expect(exec).not.toHaveBeenCalled();
    c.close();
    expect(store.get("old")?.lastUsedAt).toBeUndefined();
    expect(store.get("old")?.lastViewedAt).toBe(new Date().toISOString());
    sessions.scheduleCleanup(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get("old")).toMatchObject({ archived: true, updatedAt: meta.updatedAt });
    expect(exec.mock.calls.map(([args]) => args)).toEqual([["rm", row().id]]);
  });

  it("defaults to off and persists valid choices separately from imported profiles", async () => {
    expect(DEFAULT_CLEANUP).toEqual({ autoArchive: false, archiveHours: 42, autoDelete: false, deleteDays: 14 });
    const path = join(fixtureDir(), "app.json");
    const settings = new SettingsStore(path);
    expect(settings.get().cleanupByProfile).toEqual({});
    settings.update({ cleanupByProfile: { one: both } });
    expect(new SettingsStore(path).get().cleanupByProfile).toEqual({ one: both });
    for (const value of [0, -1, 0.1, NaN, Infinity, "7", null, undefined, 100000]) {
      expect(cleanupSettings({ ...both, archiveHours: value, deleteDays: value } as CleanupSettings)).toEqual(DEFAULT_CLEANUP);
    }
    const { store, list } = await setup(DEFAULT_CLEANUP);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(list).not.toHaveBeenCalled();
    expect(store.get("old")?.archived).toBe(false);
  });

  it("archives after 42 hours, without altering activity or postponing the independent 14 day cutoff", async () => {
    const { sessions, store, meta, exec } = await setup();
    const updatedAt = new Date(Date.now() - 42 * HOUR + 31_000).toISOString();
    store.save({ ...meta, updatedAt });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.get("old")?.archived).toBe(false);
    await vi.advanceTimersByTimeAsync(15 * 60000);
    expect(store.get("old")).toMatchObject({ archived: true, updatedAt });
    expect(exec).not.toHaveBeenCalled();
    vi.setSystemTime(Date.parse(updatedAt) + 14 * DAY);
    sessions.scheduleCleanup(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(exec.mock.calls.map(([args]) => args)).toEqual([["rm", row().id]]);
    expect(store.get("old")).toMatchObject({ archived: true, updatedAt });
    sessions.update("old", { archived: false });
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(store.get("old")?.archived).toBe(false);
    expect(exec).toHaveBeenCalledOnce();
  });

  it("can remove a stopped pair without archiving, stopping pi, or touching the workspace", async () => {
    const { store, dir, exec, list, state, stopped } = await setup({ ...both, autoArchive: false });
    const helper = row(networkName(worker));
    list.mockResolvedValue([row(), helper]);
    state.mockResolvedValueOnce(stopped).mockResolvedValueOnce({ ...stopped, id: helper.id, networkFor: worker });
    const file = join(dir, "sessions/old/workspace/keep");
    writeFileSync(file, "project");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(exec.mock.calls.map(([args]) => args)).toEqual([
      ["rm", row().id],
      ["rm", helper.id],
    ]);
    expect(store.get("old")?.archived).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("project");
  });

  it("protects the open session, drafts, pins, active holds and recently completed work", async () => {
    const { sessions, store, meta, exec } = await setup();
    for (const id of ["draft", "pin", "hold", "recent"]) store.save({ ...meta, id, pinned: id === "pin" });
    sessions.setVisible("old");
    sessions.controller("draft").draft = "do not lose";
    sessions.controller("hold").holdIdle({ until: Date.now() + DAY });
    const recent = sessions.controller("recent");
    recent.holdIdle({ until: Date.now() + DAY });
    recent.holdIdle();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.list().every((m) => !m.archived)).toBe(true);
    expect(store.get("recent")?.lastUsedAt).toBeTruthy();
    expect(exec).not.toHaveBeenCalled();
  });

  it("skips missing activity data, live workers, unverified states and mismatched labels", async () => {
    const { sessions, dir, meta, store, list, exec } = await setup();
    const other = row();
    other.labels["pico.profile"] = "different";
    for (const rows of [[row(worker, "running")], [row(worker, "paused")], [row(worker, "unknown")], [other], [row(), row(networkName(worker), "running")]]) {
      list.mockResolvedValue(rows);
      sessions.scheduleCleanup(0);
      await vi.advanceTimersByTimeAsync(1);
    }
    list.mockRejectedValueOnce(Error("offline"));
    sessions.scheduleCleanup(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get("old")?.archived).toBe(false);
    writeFileSync(join(dir, "sessions/old/session.json"), JSON.stringify({ ...meta, updatedAt: "unknown" }));
    list.mockResolvedValue([row()]);
    await vi.advanceTimersByTimeAsync(15 * 60000);
    expect(store.get("old")?.archived).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });

  it.each(["pin", "open", "disable", "switch", "shutdown", "start"])("yields to %s while Podman is inspecting", async (action) => {
    const { sessions, settings, state, exec } = await setup({ ...both, autoArchive: false });
    const c = sessions.controller("old");
    const start = vi.spyOn(c as unknown as { startDriver(): Promise<void> }, "startDriver").mockResolvedValue();
    let resolve!: (state: PodmanState) => void;
    const promise = new Promise<PodmanState>((done) => (resolve = done));
    state.mockReturnValueOnce(promise);
    await vi.advanceTimersByTimeAsync(30000);
    expect(state).toHaveBeenCalled();
    let done: Promise<unknown> | undefined;
    if (action === "open") sessions.setVisible("old");
    if (action === "pin") sessions.update("old", { pinned: true });
    if (action === "disable") {
      settings.cleanupByProfile.profile = DEFAULT_CLEANUP;
      sessions.scheduleCleanup(0);
    }
    if (action === "switch") done = sessions.setProfile(null, "");
    if (action === "shutdown") done = sessions.shutdown();
    if (action === "start") done = c.ensureRpc().catch(() => undefined);
    resolve({ state: "exited", id: row().id, owner, stoppedAt: Date.now() - 20 * DAY });
    await done;
    await vi.advanceTimersByTimeAsync(100);
    expect(exec).not.toHaveBeenCalled();
    if (action === "start") expect(start).toHaveBeenCalledOnce();
  });

  it("rechecks container identity, stop time and state instead of trusting an old inventory", async () => {
    const { sessions, stopped, state, exec } = await setup({ ...both, autoArchive: false });
    for (const change of [{ state: "running" as const }, { owner: "foreign" }, { id: "new" }, { stoppedAt: Date.now() }, { stoppedAt: undefined }]) {
      state.mockResolvedValueOnce({ ...stopped, ...change });
      sessions.scheduleCleanup(0);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(exec).not.toHaveBeenCalled();
  });
});

it.each([{ text: "a draft" }, { images: true }, { files: true }, { edits: true }, { side: true }])(
  "protects drafts after profile changes %j",
  async (draft) => {
    const { sessions, store, exec, dir } = await setup();
    sessions.setDraft(profile.id, "old", draft);
    await sessions.setProfile(null, "");
    await sessions.setProfile(profile, dir);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(store.get("old")?.archived).toBe(false);
    expect(exec).not.toHaveBeenCalled();
    expect(sessions.controller("old").draft).toBe("text" in draft ? draft.text : "");
    sessions.setDraft(profile.id, "old", { text: "", images: false, files: false, edits: false, side: false });
    sessions.scheduleCleanup(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.get("old")?.archived).toBe(true);
    expect(exec).toHaveBeenCalled();
  },
);

it("keeps a damaged activity date ineligible after a passive visit", async () => {
  const { sessions, store, dir, exec, meta } = await setup();
  writeFileSync(join(dir, "sessions/old/session.json"), JSON.stringify({ ...meta, lastUsedAt: "bad" }));
  sessions.controller("old").open();
  sessions.controller("old").close();
  await vi.advanceTimersByTimeAsync(30_001);
  expect(store.get("old")?.archived).toBe(false);
  expect(exec).not.toHaveBeenCalled();
});

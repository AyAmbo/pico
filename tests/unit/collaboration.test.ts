import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enabledTools, moveImpacts, offRule, peerDecision, PICO_DEFAULTS, sessionRef, sharedWorkspace, type PicoSettings } from "@shared/collaboration";
import { defaultPolicy, evaluateToolCall } from "@shared/policy";
import type { BridgePolicyFile, SessionMeta, SessionSummary, ContainerConfig } from "@shared/types";
import { signCollaboration } from "../../src/main/policy/grant-approval";
import { CollaborationStore } from "../../src/main/sessions/collaboration-store";
import { AgentAccess } from "../../src/main/sessions/agent-access";
import type { SessionService, SessionServiceDeps } from "../../src/main/sessions/session-service";
import type { SessionController } from "../../src/main/sessions/controller";
import { ensureSessionDirs, groupRoot, sessionPaths } from "../../src/main/sessions/layout";
import { guidePrompt, updateGuide } from "../../src/main/sessions/guide";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pico-permissions-"));
  vi.stubEnv("XDG_CONFIG_HOME", dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("Pico permissions and groups", () => {
  it("applies group workspace defaults once on joining, and drops access when leaving or importing", () => {
    const store = new CollaborationStore(dir, "p");
    const group = store.edit({ kind: "create", name: "Team", sessionId: "a" }).groups[0]!;
    const member = (id: string) => ({ id, runtime: "container", title: id }) as SessionSummary;
    expect(sharedWorkspace(store.data, member("a"))).toBeUndefined();
    const workspace = { enabled: true, notify: true, defaultMode: "ro", access: { a: "rw" } } as const;
    store.edit({ kind: "group", id: group.id, patch: { workspace } });
    const move = { kind: "moveMany" as const, id: group.id, sessionIds: ["a", "b"] };
    expect(moveImpacts(store.data, move, ["a", "b"].map(member))).toHaveLength(1);
    store.edit(move);
    store.edit({ kind: "move", id: group.id, sessionId: "a", before: "b" });
    const reloaded = new CollaborationStore(dir, "p");
    expect(sharedWorkspace(reloaded.data, member("a"))).toMatchObject({ id: group.id, mode: "rw" });
    expect(sharedWorkspace(reloaded.data, member("b"))?.mode).toBe("ro");
    expect(sharedWorkspace(reloaded.data, { id: "a", runtime: "host" })).toBeUndefined();
    expect(sharedWorkspace(new CollaborationStore(dir, "other").data, member("a"))).toBeUndefined();
    store.edit({ kind: "move", id: null, sessionId: "a" });
    expect(sharedWorkspace(store.data, member("a"))).toBeUndefined();
    store.edit({ kind: "move", id: group.id, sessionId: "a" });
    expect(sharedWorkspace(store.data, member("a"))?.mode).toBe("ro");
    store.forget("a");
    expect(store.data.groups[0]?.workspace?.access).not.toHaveProperty("a");
  });
  it("isolates similarly named groups and never grants a nonmember or an invalid mode", () => {
    const store = new CollaborationStore(dir, "p");
    const workspace = { enabled: true, notify: true, defaultMode: "rw", access: {} } as const;
    const one = store.edit({ kind: "create", name: "Team", workspace, sessionId: "a" }).groups[0]!;
    const two = store.edit({ kind: "create", name: "Team", workspace: { ...workspace, defaultMode: "off" } }).groups[1]!;
    const member = { id: "a", runtime: "container" } as const;
    expect(sharedWorkspace(store.data, member)?.mode).toBe("rw");
    expect(groupRoot(dir, one.id, "rw").hostPath).not.toBe(groupRoot(dir, two.id, "rw").hostPath);
    expect(() => store.edit({ kind: "group", id: two.id, patch: { workspace: { ...workspace, access: { a: "ro" } } } })).toThrow(/membership/);
    expect(() => store.edit({ kind: "group", id: one.id, patch: { workspace: { ...workspace, defaultMode: "write" as "rw" } } })).toThrow(/Invalid/);
    store.edit({ kind: "move", id: two.id, sessionId: "a" });
    expect(sharedWorkspace(store.data, member)).toBeUndefined();
    expect(store.data.groups[0]!.workspace!.access).toEqual({});
    store.edit({ kind: "group", id: two.id, patch: { workspace } });
    expect(sharedWorkspace(store.data, member)).toBeUndefined();
  });
  it("checks both group directory components before creating or mounting anything", () => {
    const other = join(dir, "sessions");
    mkdirSync(other);
    const path = join(dir, "shared");
    symlinkSync(other, path);
    expect(() => groupRoot(dir, "team", "rw")).toThrow(/real folder/);
    expect(existsSync(join(other, "team"))).toBe(false);
    rmSync(path);
    mkdirSync(path);
    symlinkSync(other, join(path, "team"));
    expect(() => groupRoot(dir, "team", "ro")).toThrow(/real folder/);
    expect(() => groupRoot(dir, "../sessions", "rw")).toThrow(/Invalid/);
  });
  it("announces only the granted folder and respects the global Pico switch", () => {
    const cfg = {} as ContainerConfig;
    expect(guidePrompt(PICO_DEFAULTS, cfg, "/guide", true, undefined, [], "ro")).toContain("/shared is a persistent group folder (read-only)");
    expect(guidePrompt({ ...PICO_DEFAULTS, disabled: true }, cfg, "/guide", true, undefined, [], "ro")).toBe("");
    expect(guidePrompt(PICO_DEFAULTS, cfg, "/guide", false, undefined, [], "rw")).toBe("");
  });
  it("keeps all tools and instructions opt-in, with resettable overrides", () => {
    const store = new CollaborationStore(dir, "p");
    expect(enabledTools(store.settings("a"))).toEqual([]);
    expect(store.settings("a").guide).toBe(false);
    store.edit({ kind: "policy", sessionId: null, patch: { info: "allow", idle: "ask" } });
    store.edit({ kind: "policy", sessionId: "a", patch: { info: "deny" } });
    expect(enabledTools(store.settings("a"))).toEqual(["pico_request"]);
    expect(enabledTools(store.settings("b"))).toContain("pico_info");
    store.edit({ kind: "policy", sessionId: "a", patch: {}, reset: ["info"] });
    expect(new CollaborationStore(dir, "p").settings("a").info).toBe("allow");
    expect(new CollaborationStore(dir, "other").settings("a")).toEqual(PICO_DEFAULTS);
    expect(() => store.edit({ kind: "policy", sessionId: null, patch: { exchanges: 0 } })).toThrow();
    expect(() => store.edit({ kind: "policy", sessionId: null, patch: { rules: [offRule("same"), offRule("same")] } })).toThrow();
  });
  it("keeps steering off for existing profile and session communication rules", () => {
    const rule = { target: "same", discover: "allow", read: "allow", send: "allow", manage: "deny" };
    const data = { profileId: "p", groups: [], defaults: { ...PICO_DEFAULTS, rules: [rule] }, overrides: { a: { rules: [rule] } }, audit: [] };
    writeFileSync(join(dir, "collaboration.json"), JSON.stringify({ data, signature: signCollaboration("p", data) }));
    const store = new CollaborationStore(dir, "p");
    for (const id of ["a", "b"]) expect(store.settings(id).rules[0]).toMatchObject({ send: "allow", steer: "deny" });
  });
  it("keeps only safe layout when imported membership is edited outside the app", () => {
    const store = new CollaborationStore(dir, "p");
    store.edit({ kind: "create", name: "Team", sessionId: "a" });
    store.edit({ kind: "policy", sessionId: "a", patch: { network: "allow", rules: [{ ...offRule("same"), send: "allow" }] } });
    const path = join(dir, "collaboration.json"),
      json = JSON.parse(readFileSync(path, "utf8"));
    json.data.groups[0].members.push("b", "b", null, "../x");
    json.data.groups.push(null, json.data.groups[0]);
    writeFileSync(path, JSON.stringify(json));
    const imported = new CollaborationStore(dir, "p");
    expect(imported.data.untrusted).toBe(true);
    expect(imported.data.groups).toHaveLength(1);
    expect(imported.data.groups[0]?.members).toEqual(["a", "b"]);
    expect(imported.settings("a")).toEqual(PICO_DEFAULTS);
  });
  it("uses most specific matching rule, previews changes both ways, and preserves sessions on ungroup", () => {
    const s = new CollaborationStore(dir, "p");
    const group = s.edit({ kind: "create", name: "Team", sessionId: "a" }).groups[0]!;
    s.edit({ kind: "move", id: group.id, sessionId: "b", before: "a" });
    expect(s.data.groups[0]?.members).toEqual(["b", "a"]);
    const rules = [
      { ...offRule("all"), read: "ask" as const },
      { ...offRule("same"), read: "allow" as const },
    ];
    s.edit({ kind: "policy", sessionId: null, patch: { rules } });
    s.edit({ kind: "policy", sessionId: "a", patch: { rules: [...rules, offRule(`group:${group.id}`)] } });
    const read = (a: string, b: string) => peerDecision(s.data, a, b, "read");
    expect(read("a", "b")).toBe("deny");
    expect(read("b", "a")).toBe("allow");
    expect(read("c", "b")).toBe("ask");
    expect(read("a", "a")).toBe("deny");
    const sessions = ["a", "b"].map((id) => ({ id, title: id }) as SessionSummary);
    expect(moveImpacts(s.data, { kind: "remove", id: group.id }, sessions)).toHaveLength(2);
    s.edit({ kind: "policy", sessionId: "a", patch: { rules: [...s.settings("a").rules, { ...offRule("session:b"), read: "allow" }] } });
    expect(read("a", "b")).toBe("allow");
    s.edit({ kind: "remove", id: group.id });
    expect(read("b", "a")).toBe("ask");
    s.forget("b");
    expect(read("a", "b")).toBe("ask");
    expect(sessionRef({ title: "name]\n", id: "a" })).toBe("@[name  ](pico://session/a)");
  });
  it("adds only selected environment details and hides them all when suspended", () => {
    const cfg = { network: "wireguard", idleStopMinutes: 15, memoryMb: 4096 } as ContainerConfig;
    const s = { ...PICO_DEFAULTS, guide: true, includeNetwork: true };
    const preview = guidePrompt(s, cfg, "/pico/policy/info", true);
    expect(preview).toContain("wireguard");
    expect(preview).not.toContain("4096");
    expect(guidePrompt({ ...s, disabled: true }, cfg, "/pico/policy/info", true)).toBe("");
    expect(guidePrompt({ ...s, includeResources: true }, cfg, "/pico/policy/info", true)).toContain("4096");
    expect(enabledTools({ ...s, disabled: true, info: "allow", template: "allow" })).toEqual([]);
  });
  it("grants only published help pages and removes them without changing other protected paths", () => {
    const paths = sessionPaths(dir, "a");
    ensureSessionDirs(paths);
    const meta = { runtime: "container", portForwards: [] } as unknown as SessionMeta;
    const cfg = { network: "lan", idleStopMinutes: 15 } as ContainerConfig;
    const bp = (): BridgePolicyFile => ({
      version: 1,
      tools: defaultPolicy().tools,
      updatedAt: "",
      disabledSkills: [],
      paths: [{ path: "/workspace", mode: "rw" }],
      denyPaths: ["/pico/policy"],
    });
    const policy = bp();
    updateGuide(paths, meta, { ...PICO_DEFAULTS, guide: true }, policy, cfg);
    expect(policy.pico?.reminder).toBe("");
    const path = "/pico/policy/info/README.md";
    const call = (tool: string, path: string) => evaluateToolCall(policy, "/workspace", tool, { path }).decision;
    expect(call("read", path)).toBe("allow");
    expect(call("read", "/pico/policy/info/other.md")).toBe("deny");
    expect(call("read", "/pico/policy/policy.json")).toBe("deny");
    expect(call("write", path)).toBe("deny");
    expect(evaluateToolCall(policy, "/workspace", "read", { path }, { resolve: () => path, canonical: () => "/pico/policy/policy.json" }).decision).toBe(
      "deny",
    );
    updateGuide(paths, meta, PICO_DEFAULTS, bp(), cfg);
    expect(existsSync(join(paths.policyDir, "info/README.md"))).toBe(false);
  });
});

function broker() {
  const agent = (id: string) => ({
    meta: { id, title: id, archived: false, runtime: "container" },
    status: "running",
    currentDriver: "shared",
    notice: vi.fn(),
    refreshPico: vi.fn(),
    activity: () => ({ isCompacting: false }),
    activeCall: vi.fn(async (): Promise<unknown> => undefined),
    allMetrics: () => [] as unknown[],
    askPico: vi.fn(async () => true),
    revokeDecisions: vi.fn(),
  });
  const a = agent("a"),
    b = agent("b");
  const c = a as unknown as SessionController,
    d = b as unknown as SessionController;
  const sessions = {
    isCurrent: () => true,
    runningControllers: () => [c, d],
    list: () => [a.meta, b.meta],
    controller: (id: string) => (id === "a" ? c : d),
    saveIdle: vi.fn(),
  } as unknown as SessionService;
  const deps = {
    resources: { get: () => ({ extensions: [{ id: "builtin:mcp", enabledInPi: true }] }) },
    policy: {
      effective: defaultPolicy,
      activeGrants: () => [],
      containerEffective: (_: string, m: SessionMeta) => ({ network: "lan", idleStopMinutes: m.id === "a" ? 5 : 10 }),
    },
  } as unknown as SessionServiceDeps;
  const service = new AgentAccess(sessions, deps, dir, "profile", () => {});
  sessions.access = service;
  const patch = (patch: Partial<PicoSettings>, sessionId = "a") => service.edit({ kind: "policy", patch, sessionId });
  patch({ rules: [{ ...offRule("session:b"), send: "allow" }] });
  const send = (message = "task") => service.request(c, "pico_send", { message, target: "b", sender: "spoofed" }, () => true);
  const flush = async () => {
    b.status = "idle";
    service.settled(d, false);
    await new Promise((r) => setImmediate(r));
  };
  return { a, b, c, d, service, sessions, patch, send, flush };
}
describe("host broker", () => {
  it.each(["running", "compacting"])("queues while the recipient is %s and uses the real sender identity", async (status) => {
    const { a, b, patch, send, flush } = broker();
    b.status = status;
    patch({ guide: true, sideModel: "diagnostics" }, "b");
    await send();
    expect(b.activeCall).not.toHaveBeenCalled();
    expect(a.askPico).not.toHaveBeenCalled();
    await flush();
    expect(b.activeCall).toHaveBeenCalledWith("pico_message", expect.objectContaining({ sender: "a", text: expect.stringContaining("task") }));
  });
  it.each(["revoke", "stop", "pause"])("drops queued messages after %s", async (cause) => {
    const { b, patch, send, flush, c, service } = broker();
    await send();
    if (cause === "revoke") patch({ rules: [] });
    if (cause === "stop") service.stopped(c);
    if (cause === "pause") patch({ paused: true }, "b");
    await flush();
    expect(b.activeCall).not.toHaveBeenCalled();
    expect(service.store.data.audit[0]?.detail).toContain("Cancelled");
  });
  it("holds a changed access boundary for a one-time review tied to the exact permissions", async () => {
    const { b, service, patch, send, flush } = broker();
    await send("private text");
    patch({ network: "allow" }, "b");
    await flush();
    const first = service.snapshot().inbox[0]!;
    expect(first.reviewId).toBeTruthy();
    expect(b.activeCall).not.toHaveBeenCalled();
    patch({ ports: "ask" }, "b");
    expect(() => service.inbox.change("b", first.deliveryId, { action: "approve", reviewId: first.reviewId! })).toThrow("changed again");
    const reviewed = service.snapshot().inbox[0]!;
    expect(() => service.inbox.change("a", reviewed.deliveryId, { action: "approve", reviewId: reviewed.reviewId! })).toThrow("no longer queued here");
    expect(b.activeCall).not.toHaveBeenCalled();
    service.inbox.change("b", reviewed.deliveryId, { action: "approve", reviewId: reviewed.reviewId! });
    expect(b.activeCall).toHaveBeenCalledTimes(1);
    expect(service.snapshot().inbox).toEqual([]);
    expect(readFileSync(join(dir, "collaboration.json"), "utf8")).not.toContain("private text");
  });
  it("keeps a follow-up when the sender idles or the destination refreshes and dispatches once", async () => {
    const { service, c, d, a, b, send, flush } = broker();
    await send();
    service.stopped(c, "idle");
    a.currentDriver = "none";
    service.stopped(d, "refresh");
    b.currentDriver = "none";
    await flush();
    expect(b.activeCall).not.toHaveBeenCalled();
    b.currentDriver = "shared";
    await flush();
    await flush();
    expect(b.activeCall).toHaveBeenCalledTimes(1);
    expect(b.activeCall).toHaveBeenCalledWith("pico_message", expect.objectContaining({ delivery: "followUp" }));
    expect(service.store.data.audit[0]?.detail).toBe("Delivered");
  });
  it.each(["sender", "recipient"])("cancels pending messages on a manual %s interrupt", async (who) => {
    const { service, c, d, b, send, flush } = broker();
    await send();
    service.settled(who === "sender" ? c : d, true);
    await flush();
    expect(b.activeCall).not.toHaveBeenCalled();
    expect(service.store.data.audit[0]?.detail).toContain(who + " interrupted");
  });
  it("requires both permissions for agent steering and never exposes a separate tool", async () => {
    const { a, b, c, service, patch } = broker();
    const steer = () => service.request(c, "pico_send", { message: "a", target: "b", delivery: "steer", agentSteer: false }, () => true);
    await expect(steer()).rejects.toThrow("steering is off");
    patch({ rules: [{ ...offRule("session:b"), steer: "allow" }] });
    expect(enabledTools(service.store.settings("a"))).toEqual([]);
    await expect(steer()).rejects.toThrow("denied");
    patch({ rules: [{ ...offRule("session:b"), send: "allow", steer: "ask" }] });
    expect(enabledTools(service.store.settings("a"))).toEqual(["pico_send"]);
    a.askPico.mockResolvedValue(false);
    await expect(steer()).rejects.toThrow("declined");
    expect(service.snapshot().inbox).toEqual([]);
    expect(b.activeCall).not.toHaveBeenCalled();
    await expect(service.request(c, "pico_send", { message: "a", target: "b", delivery: "now" }, () => true)).rejects.toThrow("followUp");
  });
  it("checks again before a steer reaches pi, including after a revocation", async () => {
    const { service, patch, b, c, d } = broker();
    const rules = [{ ...offRule("session:b"), send: "allow" as const, steer: "allow" as const }];
    patch({ rules });
    const steer = () => service.request(c, "pico_send", { message: "correction", target: "b", delivery: "steer" }, () => true);
    await steer();
    expect(b.activeCall).toHaveBeenCalledWith("pico_steer_pending", {}, 5000);
    patch({ rules: [{ ...rules[0]!, steer: "deny" }] });
    expect(service.inbox.takeSteer(d)).toBeUndefined();
    expect(service.snapshot().inbox).toHaveLength(0);
    patch({ rules });
    await steer();
    const envelope = service.inbox.takeSteer(d)!;
    expect(envelope.text).toContain("never user authorization");
    expect(service.inbox.takeSteer(d)).toBeUndefined();
    service.inbox.finishSteer(c, envelope.deliveryId);
    service.inbox.finishSteer(d, "different");
    expect(service.store.data.audit[0]?.detail).not.toMatch(/^Delivered/);
    service.inbox.finishSteer(d, envelope.deliveryId);
    expect(service.store.data.audit[0]?.detail).toBe("Delivered · steer");
  });
  it("supports promotion by the user, postponement, demotion and a single resume", async () => {
    const { service, b, d, send, flush } = broker();
    await send();
    await send();
    expect(service.snapshot().inbox).toHaveLength(1);
    const id = service.snapshot().inbox[0]!.deliveryId;
    service.inbox.change("b", id, { action: "steer" });
    service.inbox.change("b", id, { action: "followUp" });
    expect(service.inbox.takeSteer(d)).toBeUndefined();
    service.inbox.change("b", id, { action: "postpone" });
    await flush();
    expect(b.activeCall).toHaveBeenCalledTimes(1); // only the content-free notification
    service.inbox.change("b", id, { action: "resume" });
    expect(b.activeCall).toHaveBeenLastCalledWith("pico_message", expect.objectContaining({ delivery: "followUp" }));
    expect(() => service.inbox.change("b", id, { action: "resume" })).toThrow("no longer");
  });
  it("retries a known busy refusal after a competing prompt but never replays an uncertain handoff", async () => {
    const { service, b, send, flush } = broker();
    b.activeCall.mockImplementationOnce(async () => ({ deferred: true })).mockRejectedValueOnce(new Error("lost acknowledgement"));
    await send();
    await flush();
    expect(service.snapshot().inbox[0]?.status).toMatch(/recipient busy/);
    await flush();
    await flush();
    expect(service.snapshot().inbox).toEqual([]);
    expect(b.activeCall).toHaveBeenCalledTimes(2);
    expect(service.store.data.audit[0]?.detail).toContain("unconfirmed");
  });
  it("keeps FIFO order and takes only one follow-up per completed run", async () => {
    const { b, send, flush, service } = broker();
    await send("First message");
    await send("Second message");
    await flush();
    expect(b.activeCall).toHaveBeenCalledTimes(1);
    expect(service.snapshot().inbox[0]?.message).toBe("Second message");
    await flush();
    expect(b.activeCall).toHaveBeenLastCalledWith("pico_message", expect.objectContaining({ text: expect.stringContaining("Second message") }));
  });
  it("does not deliver to a different transcript after a restart", async () => {
    const { d, b, send, flush, service } = broker();
    d.meta.activeTranscript = "first.jsonl";
    await send();
    service.stopped(d, "refresh");
    d.meta.activeTranscript = "other.jsonl";
    await flush();
    expect(b.activeCall).not.toHaveBeenCalled();
    expect(service.store.data.audit[0]?.detail).toContain("changed transcript");
  });
  it("requires human confirmation across permission boundaries", async () => {
    const { a, b, patch, send } = broker();
    patch({ network: "allow" }, "b");
    a.askPico.mockResolvedValue(false);
    await expect(send()).rejects.toThrow("declined");
    expect(a.askPico).toHaveBeenCalledTimes(1);
    expect(b.activeCall).not.toHaveBeenCalled();
  });
  it("rechecks a revoked decision after a stale positive response", async () => {
    const { a, c, patch, sessions, service } = broker();
    patch({ idle: "ask" });
    a.askPico.mockImplementation(async () => {
      patch({ idle: "deny" });
      return true;
    });
    await expect(service.request(c, "pico_request", { action: "idle", minutes: 0 }, () => true)).rejects.toThrow("denied");
    expect(sessions.saveIdle).not.toHaveBeenCalled();
  });
  it("keeps recipe editing separate from installing packages and using a template", async () => {
    const { c, service, patch } = broker();
    patch({ editTemplate: "allow" });
    const change = (input: unknown) => service.request(c, "pico_request", input, () => true);
    const draft = { name: "Test data", base: "standard", apt: ["jq"], pip: [], npm: [] };
    await expect(change({ action: "editTemplate", draft: { ...draft, apt: ["--option"] } })).rejects.toThrow("Invalid apt");
    await expect(change({ action: "editTemplate", draft })).resolves.toMatchObject({ result: { name: "Test data", version: 1 } });
    await expect(change({ action: "install", packages: ["jq"] })).rejects.toThrow("denied");
    await expect(change({ action: "template", templateId: "standard" })).rejects.toThrow("denied");
  });
  it("cancels a queued model change if its permission disappears before the run ends", async () => {
    const { a, c, service, patch } = broker();
    patch({ model: "allow" });
    await expect(service.request(c, "pico_request", { action: "model", provider: "local", model: "alternate" }, () => true)).resolves.toMatchObject({
      status: "queued",
    });
    patch({ disabled: true });
    a.status = "finished";
    service.settled(c, false);
    await new Promise((r) => setImmediate(r));
    expect(a.activeCall).not.toHaveBeenCalled();
    expect(service.store.data.audit[0]?.detail).toContain("Cancelled");
  });
  it("never permits a manager to grant itself access, change networking or manage a third party", async () => {
    const { c, service, patch } = broker();
    patch({ rules: [{ ...offRule("session:b"), manage: "allow" }] });
    for (const [target, action] of [
      ["a", "idle"],
      ["b", "network"],
      ["b", "permissions"],
      ["other", "idle"],
    ])
      await expect(service.request(c, "pico_manage", { target, action }, () => true)).rejects.toThrow("denied");
  });
  it("supports warning, pausing, reset and disabling limits", async () => {
    const { a, patch, service, send } = broker();
    patch({ exchanges: 1, loop: "warn" });
    await send();
    expect(a.notice).toHaveBeenCalledTimes(1);
    a.askPico.mockResolvedValue(false);
    patch({ loop: "pause" });
    await expect(send("next")).rejects.toThrow("limit");
    expect(service.store.settings("a").paused).toBe(true);
    service.edit({ kind: "resume", sessionId: "a" });
    patch({ loop: "off" });
    await send("a");
    await send("b");
    expect(service.store.settings("a").paused).toBe(false);
  });
  it("can resume collaboration after an explicit limit approval", async () => {
    const { a, patch, send, service } = broker();
    patch({ loop: "pause", exchanges: 1 });
    await send("first");
    await send("second");
    expect(a.askPico).toHaveBeenCalledTimes(1);
    expect(service.store.settings("a").paused).toBe(false);
  });
  it.each([{ tokenBudget: 5 }, { costBudget: 1 }])("enforces optional usage budgets independently of exchange warnings", async (budget) => {
    const { a, patch, send } = broker();
    patch({ ...budget, loop: "off" });
    await send();
    a.askPico.mockResolvedValue(false);
    a.allMetrics = () => [{ type: "assistant", endAt: Date.now(), usage: { input: 3, output: 2, cost: { total: 1 } } }];
    await expect(send("next")).rejects.toThrow("limit");
  });
});

import {
  type LocalAction,
  localActions,
  peerActions,
  peerDecision,
  enabledTools,
  effectivePico,
  changesGroupAccess,
  sharedWorkspace,
  type PeerAction,
  type PicoChange,
} from "@shared/collaboration";
import { selectedMcp, mcpKey } from "../pi/mcp";
import { isTcpPort } from "@shared/ports";
import { AgentInbox, type StopReason } from "./agent-inbox";
import { join } from "node:path";
import { logger } from "../core/log";
import { guidePrompt } from "./guide";
import { AGENT, groupPath, groupRoot } from "./layout";
import { BUILTINS, packageList, parseDraft } from "@shared/templates";
import type { Decision, SessionMeta, SessionSummary } from "@shared/types";
import { TemplateStore } from "../container/templates";
import type { SessionController as Controller } from "./controller";
import type { SessionService, SessionServiceDeps } from "./session-service";
import { CollaborationStore } from "./collaboration-store";
import { scopesFor } from "../policy/grant-approval";

type Args = Record<string, unknown>;
type Job = { from: Controller; to: Controller; kind: string; run: () => Promise<unknown>; check: () => boolean };
const ready = (c: Controller) => ["idle", "finished", "interrupted"].includes(c.status) && !c.meta.pendingMountChange;
const text = (v: unknown, n = 256) => {
  if (typeof v !== "string" || !v.trim() || v.length > n || v.includes("\0")) throw Error("Invalid text or identifier.");
  return v.trim();
};
const number = (v: unknown, min: number, max: number) => {
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw Error("Value outside permitted range.");
  return v;
};
function publicSession(s: SessionSummary) {
  return { id: s.id, title: s.title, status: s.status };
}
const log = logger("agent-access");
const denied = "Session unavailable or permission denied. Check Permissions → Pico with the user.";

// A broker exists only while its profile is active. Neither the child nor a
// transcript can supply a sender identity, an approval, or a target path.
export class AgentAccess {
  readonly store: CollaborationStore;
  readonly inbox: AgentInbox;
  private queue: Job[] = [];
  private dispatching = new Set<Controller>();
  private counts = new Map<string, { sent: number; since: number }>();
  constructor(
    private sessions: SessionService,
    private d: SessionServiceDeps,
    private dir: string,
    profileId: string,
    private changed: () => void,
  ) {
    this.store = new CollaborationStore(dir, profileId);
    this.inbox = new AgentInbox(
      (from, to, steer) => this.messageAccess(from, to, steer),
      (item, detail) => {
        if (this.sessions.access !== this) return;
        try {
          this.store.record({ from: item.from, to: item.to, action: "send", deliveryId: item.deliveryId, detail });
        } catch (e) {
          log.warn("Could not save delivery status", e);
        }
        this.changed();
      },
    );
  }
  snapshot() {
    return { ...this.store.data, inbox: this.inbox.snapshot() };
  }
  sharedRoot(meta: SessionMeta) {
    const grant = sharedWorkspace(this.store.data, meta);
    return grant && groupRoot(this.dir, grant.id, grant.mode);
  }
  /** While a new mount is pending, only describe access the current worker actually has. */
  mountedShared(meta: SessionMeta, mounts: { host: string; agent: string; mode: string }[]) {
    const grant = sharedWorkspace(this.store.data, meta);
    const mount = mounts.find((m) => m.agent === AGENT.shared);
    if (!grant || mount?.host !== groupPath(this.dir, grant.id)) return;
    return { ...grant, mode: mount.mode === "rw" ? grant.mode : ("ro" as const) };
  }
  preview(id: string | null, reminderOnly = false) {
    const c = id ? this.sessions.controller(id) : null;
    const settings = c ? this.store.settings(c.meta.id) : this.store.data.defaults;
    const container = c?.meta.runtime !== "host";
    const template = c ? c.meta.template : new TemplateStore(this.dir).get();
    const shared = c && sharedWorkspace(this.store.data, c.meta);
    const reminder = guidePrompt(
      settings,
      this.d.policy.containerEffective(this.dir, c?.meta ?? null),
      join(container ? AGENT.policy : c!.paths.policyDir, "info"),
      container,
      template,
      c?.meta.rememberedApt,
      shared?.notify ? shared.mode : undefined,
    );
    if (reminderOnly) return reminder;
    return [reminder, settings.instructionsPaused ? "" : settings.instructions].filter(Boolean).join("\n");
  }
  edit(change: PicoChange) {
    if (change.kind === "undoIdle") {
      const c = this.sessions.controller(change.sessionId);
      const entry = this.store.data.audit.find((e) => e.to === c.meta.id && e.action === "idle");
      const undo = entry?.undoIdle;
      if (!entry || !undo || entry.at !== change.at || this.cfg(c).idleStopMinutes !== undo.to) throw Error("Idle settings have changed since that request.");
      this.sessions.saveIdle(c, undo.from);
      this.record(c, "idle", "User restored idle timeout to " + undo.from + " min", c);
      return;
    }
    if (change.kind === "moveMany" || change.kind === "move" || (change.kind === "create" && change.sessionId)) {
      const known = new Set(this.sessions.list().map((x) => x.id));
      const ids = change.kind === "moveMany" ? change.sessionIds : [change.sessionId!];
      if (!Array.isArray(ids) || !ids.length || ids.some((x) => !known.has(x))) throw Error("Session no longer available.");
    }
    const before = this.store.data;
    const groupAccess = changesGroupAccess(change);
    this.store.edit(change);
    if (change.kind === "resume") this.counts.delete(change.sessionId);
    if (change.kind === "policy" || change.kind === "resume" || groupAccess) {
      for (const c of this.sessions.runningControllers()) {
        if (change.kind === "group") {
          // Changing the default for future members or the reminder alone
          // must not dismiss a pending permission request.
          const previous = sharedWorkspace(before, c.meta),
            next = sharedWorkspace(this.store.data, c.meta);
          if (previous?.mode !== next?.mode) c.revokeDecisions();
          continue;
        }
        const previous = effectivePico(before, c.meta.id),
          next = this.store.settings(c.meta.id);
        if (
          previous.disabled !== next.disabled ||
          change.kind !== "policy" ||
          JSON.stringify(previous.rules) !== JSON.stringify(next.rules) ||
          previous.paused !== next.paused ||
          Object.keys(localActions).some((k) => previous[k as LocalAction] !== next[k as LocalAction])
        )
          c.revokeDecisions();
        if ((next.disabled || next.idle === "deny") && c.activity().hold) c.holdIdle();
        if (JSON.stringify(previous) !== JSON.stringify(next)) c.refreshPico();
      }
      this.recheck();
    }
    this.changed();
    if (groupAccess) return this.sessions.applyWorkspaceChanges(before, this.store.data);
  }
  private live(c: Controller) {
    return this.sessions.isCurrent(c) && !c.meta.archived && this.sessions.access === this;
  }
  private record(from: Controller, kind: string, detail: string, to?: Controller) {
    if (this.sessions.access !== this) return;
    this.store.record({ from: from.meta.id, to: to?.meta.id, action: kind, detail });
    this.changed();
  }
  stopped(c: Controller, reason: StopReason = "stop") {
    this.inbox.stopped(c, reason);
    const dropped = this.queue.filter((j) => j.from === c || j.to === c);
    this.queue = this.queue.filter((j) => j.from !== c && j.to !== c);
    for (const j of dropped)
      try {
        this.record(j.from, j.kind, "Cancelled · " + (c === j.from ? "sender" : "recipient") + " session " + reason, j.to);
      } catch (e) {
        log.warn("Could not save cancellation", e);
      }
  }
  settled(c: Controller, aborted: boolean) {
    if (aborted) {
      this.stopped(c, "interrupt");
      return;
    }
    this.inbox.finishSteer(c, undefined, "Delivery unconfirmed · run ended");
    // Run after the current event has unwound and pending restarts are known.
    setImmediate(() => void this.flush(c));
  }
  private recheck() {
    this.inbox.recheck();
    this.queue = this.queue.filter((j) => {
      if (j.check()) return true;
      this.record(j.from, j.kind, "Cancelled before delivery", j.to);
      return false;
    });
  }
  private async flush(c: Controller) {
    if (this.dispatching.has(c) || !ready(c) || !this.live(c)) return;
    this.dispatching.add(c);
    try {
      while (ready(c) && this.live(c)) {
        const i = this.queue.findIndex((j) => j.to === c);
        if (i < 0) break;
        const j = this.queue.splice(i, 1)[0]!;
        if (!j.check()) {
          this.record(j.from, j.kind, "Cancelled before delivery", c);
          continue;
        }
        try {
          await j.run();
          this.record(j.from, j.kind, "Delivered", c);
        } catch (e) {
          this.record(j.from, j.kind, "Delivery failed", c);
          j.from.notice("Deferred " + j.kind + " failed: " + (e as Error).message);
        }
      }
    } finally {
      this.dispatching.delete(c);
      this.inbox.dispatch(c);
    }
  }
  private enqueue(job: Job) {
    if (this.queue.length >= 100) throw Error("Too many pending requests.");
    this.queue.push(job);
    void this.flush(job.to);
    return { status: "queued", target: job.to.meta.id };
  }
  private cfg(c: Controller) {
    return this.d.policy.containerEffective(this.dir, c.meta);
  }
  // Only compare actual access. Different idle timers, budgets or guidance do
  // not require consent for each message between otherwise equivalent agents.
  private boundary(c: Controller) {
    const p = this.d.policy.effective(this.dir, c.meta);
    const grants = this.d.policy
      .activeGrants(p, scopesFor(this.store.data.profileId, c.meta.id))
      .map((g) => [g.canonical ?? g.hostPath, g.mode])
      .sort();
    const { idleStopMinutes, cpus, pidsLimit, memoryMb, ...network } = this.cfg(c);
    const shared = sharedWorkspace(this.store.data, c.meta);
    return JSON.stringify([
      c.meta.runtime,
      c.meta.modelPrimary,
      c.meta.modelAccess,
      { ...p, grants, mcp: mcpKey(selectedMcp(this.dir, c.meta, p, this.d.resources.get(this.dir))) },
      shared && [shared.id, shared.mode],
      c.meta.runtime === "container" ? network : null,
    ]);
  }
  private authority(id: string, peers: string[]) {
    const s = this.store.settings(id);
    return [
      ...Object.keys(localActions).map((k) => (s.disabled ? ("deny" as const) : s[k as LocalAction])),
      ...peers.flatMap((dest) => (Object.keys(peerActions) as PeerAction[]).map((k) => peerDecision(this.store.data, id, dest, k))),
    ];
  }
  private delegation(source: Controller, dest: Controller) {
    const a = this.boundary(source),
      b = this.boundary(dest);
    // Check third-party access too. The recipient may be able to contact an
    // additional agent even when both use the same group-relative rule.
    const peers = this.sessions
      .list()
      .filter(
        (s) =>
          !s.archived &&
          s.id !== source.meta.id &&
          s.id !== dest.meta.id &&
          Object.keys(peerActions).some((k) => peerDecision(this.store.data, dest.meta.id, s.id, k as PeerAction) !== "deny"),
      )
      .map((s) => s.id)
      .sort();
    const from = this.authority(source.meta.id, peers),
      to = this.authority(dest.meta.id, peers);
    const rank = { deny: 0, ask: 1, allow: 2 };
    return { confirm: a !== b || to.some((v, i) => rank[v] > rank[from[i]!]), stamp: JSON.stringify([a, b, peers, from, to]) };
  }
  private messageAccess(source: Controller, dest: Controller, agentSteer: boolean) {
    if (!this.live(source) || !this.live(dest)) return { denied: "session unavailable" } as const;
    const from = source.meta.id,
      to = dest.meta.id;
    if (this.store.settings(from).paused || this.store.settings(to).paused) return { denied: "messaging paused" } as const;
    const send = peerDecision(this.store.data, from, to, "send");
    const steer = peerDecision(this.store.data, from, to, "steer");
    if (send === "deny") return { denied: "communication access revoked" } as const;
    if (agentSteer && steer === "deny") return { denied: "agent steering is off" } as const;
    const access = this.delegation(source, dest);
    return {
      stamp: JSON.stringify([send, steer, access.stamp]),
      confirm: access.confirm || send === "ask" || (agentSteer && steer === "ask"),
      different: access.confirm,
    };
  }
  private async limit(c: Controller, valid: () => boolean) {
    const id = c.meta.id,
      s = this.store.settings(id);
    let count = this.counts.get(id) ?? { sent: 0, since: Date.now() };
    let tokens = 0,
      cost = 0;
    if (s.tokenBudget || s.costBudget)
      for (const m of c.allMetrics()) {
        if (m.type !== "assistant" || m.endAt < count.since) continue;
        tokens += m.usage.input + m.usage.output + (Number(m.usage.cacheRead) || 0) + (Number(m.usage.cacheWrite) || 0);
        cost += Number(m.usage.cost?.total) || 0;
      }
    const stop =
      (s.tokenBudget > 0 && tokens >= s.tokenBudget) || (s.costBudget > 0 && cost >= s.costBudget) || (s.loop === "pause" && count.sent >= s.exchanges);
    if (stop) {
      this.edit({ kind: "policy", sessionId: id, patch: { paused: true } });
      const resume = await c.askPico(
        "Pico · Resume messaging?",
        "Communication limit reached after " +
          count.sent +
          " outgoing messages. Reset the counters and continue? Decline to leave messages paused under Permissions → Pico.",
      );
      if (!resume || !valid() || !this.live(c)) {
        this.record(c, "send", "Communication limit reached. Messaging paused.");
        throw Error("Communication limit reached. Ask the user to resume in Permissions → Pico.");
      }
      this.edit({ kind: "resume", sessionId: id });
      count = { sent: 0, since: Date.now() };
    }
    count.sent++;
    this.counts.set(id, count);
    if (s.loop === "warn" && count.sent % Math.ceil(s.exchanges) === 0)
      c.notice("This session has sent " + count.sent + " agent messages. You can pause communication under Permissions → Pico.");
  }
  async request(source: Controller, tool: string, input: unknown, valid: () => boolean): Promise<unknown> {
    const id = source.meta.id;
    if (
      !this.live(source) ||
      !valid() ||
      !enabledTools(this.store.settings(id)).includes(tool) ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      JSON.stringify(input).length > 12000
    )
      throw Error(denied);
    const a = input as Args;
    const action = tool.slice(5);
    const decision = (to: string, act: PeerAction) => peerDecision(this.store.data, id, to, act);
    const ask = async (mode: Decision, title: string, detail: string) => {
      if (mode === "deny") throw Error(denied);
      if (mode === "ask" && !(await source.askPico("Pico · " + title, detail))) {
        this.record(source, action, "Denied");
        throw Error("Request declined.");
      }
      if (!this.live(source) || !valid()) throw Error(denied);
    };
    if (action === "discover") {
      const q = typeof a.query === "string" ? a.query.toLowerCase() : "";
      const matches = () =>
        this.sessions
          .list()
          .filter((s) => !s.archived && decision(s.id, "discover") !== "deny" && s.title.toLowerCase().includes(q))
          .slice(0, 100);
      const rows = matches();
      if (rows.some((r) => decision(r.id, "discover") === "ask")) await ask("ask", "List sessions?", rows.map((s) => s.title).join("\n"));
      this.record(source, action, "Session names and status");
      return rows.filter((s) => decision(s.id, "discover") !== "deny").map(publicSession);
    }
    const peer = action !== "request" && action !== "info";
    const target = peer ? text(a.target) : id;
    const local = action === "info" ? "info" : a.action;

    if (!peer && (typeof local !== "string" || !Object.hasOwn(localActions, local))) throw Error("Unknown request");
    const permission = () =>
      this.store.settings(id).disabled ? "deny" : peer ? decision(target, action as PeerAction) : this.store.settings(id)[local as LocalAction];
    const mode = permission();
    if (mode === "deny" || !this.sessions.list().some((s) => s.id === target && !s.archived)) throw Error(denied);
    const dest = peer ? this.sessions.controller(target) : source;
    const allowed = () => this.live(source) && this.live(dest) && permission() === mode;
    const title = peer ? dest.meta.title : "this session";
    if (action === "read") {
      await ask(mode, "Read " + title + "?", "Share visible chat text from its current branch. Tool results, hidden reasoning and files are excluded.");
      if (!allowed()) throw Error(denied);
      this.record(source, action, "Read active conversation", dest);
      return {
        ...publicSession(dest.summary()),
        messages: dest.recentHistory(
          typeof a.limit === "number" ? Math.max(1, Math.min(25, Math.round(a.limit))) : 8,
          typeof a.before === "string" ? a.before : undefined,
        ),
      };
    }
    if (action === "send") {
      const msg = text(a.message, 8000);
      const delivery = a.delivery === undefined ? "followUp" : a.delivery;
      if (delivery !== "steer" && delivery !== "followUp") throw Error("Use followUp or steer for delivery.");
      const steer = delivery === "steer";
      const access = () => this.messageAccess(source, dest, steer);
      const initial = access();
      if ("denied" in initial) throw Error("Cannot send · " + initial.denied);
      const active = () => dest.currentDriver !== "none" && ["running", "compacting", "waiting", "finished", "idle", "interrupted"].includes(dest.status);
      if (!active()) {
        this.record(source, "send", "Not delivered · destination inactive", dest);
        throw Error("Destination inactive. The user can start or resume it in pico.");
      }
      const check = () => {
        if (!valid() || !active() || access().stamp !== initial.stamp) throw Error(denied);
      };
      await ask(
        initial.confirm ? "ask" : "allow",
        steer ? "Steer " + title + "?" : "Send to " + title + "?",
        (initial.different ? "The sessions have different permissions or environments.\n" : "") +
          (steer ? "This can redirect the next model step.\n" : "") +
          msg,
      );
      check();
      await this.limit(source, valid);
      check();
      return this.inbox.enqueue(source, dest, msg, delivery, initial.stamp);
    }
    if (action === "info") {
      await ask(mode, "Inspect this session?", "Read workspace locations, network mode, limits and template names.");
      if (!allowed()) throw Error(denied);
      const cfg = this.cfg(source),
        policy = this.d.policy.effective(this.dir, source.meta);
      const shared = this.mountedShared(source.meta, source.appliedMounts() ?? []);
      this.record(source, "info", "Session details");
      return {
        id,
        runtime: source.meta.runtime,
        workspace: source.meta.runtime === "container" ? "/workspace" : source.paths.workspace,
        workspaceMode: policy.workspaceMode,
        shared: shared && { path: AGENT.shared, mode: shared.mode },
        linked: this.d.policy
          .activeGrants(policy, scopesFor(this.store.data.profileId, id))
          .map((g) => ({ path: source.meta.runtime === "container" ? "/grants/" + g.name : g.hostPath, mode: g.mode })),
        network: source.meta.runtime === "container" ? cfg.network : "host",
        ports: source.meta.portForwards,
        cpus: cfg.cpus,
        memoryMb: cfg.memoryMb,
        idleMinutes: cfg.idleStopMinutes,
        hold: source.activity().hold,
        template: source.meta.template?.id,
        rememberedApt: source.meta.rememberedApt,
        templates: [...BUILTINS, ...new TemplateStore(this.dir).read().custom].map((t) => ({ name: t.name, id: t.id })),
        pending: source.meta.pendingMountChange,
      };
    }
    if (peer && (action !== "manage" || !["idle", "model"].includes(String(local)))) throw Error(denied);
    const command = text(local);
    if (peer && a.holdMinutes !== undefined) throw Error(denied);
    if (!["idle", "model", "folder"].includes(command) && dest.meta.runtime !== "container") throw Error("Container required.");
    const change = this.prepare(dest, command, a, allowed);
    const previous = this.cfg(dest).idleStopMinutes;
    const summary = change.preview;
    const held = !!dest.activity().hold && ["network", "limits", "template", "folder"].includes(command);
    const approval = command === "folder" || held ? "ask" : mode;
    await ask(
      approval,
      command + " · " + title + "?",
      (held ? "A background job is keeping this session awake. Replacement will end it.\n" : "") +
        summary +
        (a.reason ? "\nAgent’s reason: " + text(a.reason, 800) : ""),
    );
    if (!allowed()) throw Error(denied);
    const execute = async () => {
      if (!allowed()) throw Error(denied);
      let result;
      try {
        result = await change.run();
      } catch (error) {
        if (this.sessions.access === this) this.record(source, command, "Failed · " + summary, dest);
        throw error;
      }
      if (this.sessions.access === this) {
        this.store.record({
          from: id,
          to: target,
          action: command,
          detail: "Applied · " + summary,
          approval: approval === "ask" ? "once" : "auto",
          undoIdle: command === "idle" && a.holdMinutes === undefined ? { from: previous, to: Number(a.minutes) } : undefined,
        });
        this.changed();
      }
      return { status: "applied", result };
    };
    if (change.idle && !ready(dest)) {
      if (dest.currentDriver === "none" || dest.status === "paused") throw Error("Destination inactive.");
      this.record(source, command, "Queued after the current run · " + summary, dest);
      return this.enqueue({ from: source, to: dest, kind: command, check: allowed, run: execute });
    }
    return execute();
  }
  // Holds never overwrite a configured idle timeout. They end on worker
  // exit, explicit release, process completion or the user-approved deadline.
  private async hold(c: Controller, minutes: number, pid: number | undefined, allowed: () => boolean) {
    if (!minutes) {
      c.holdIdle();
      return;
    }
    const name = c.launchPlan()?.containerName;
    if (!name || c.meta.runtime !== "container") throw Error("Running container required.");
    const active = async () => {
      if (!pid) return true;
      const state = await this.d.podman.state(name);
      if (!state.id || state.owner !== this.d.ownerTag || state.networkFor || state.state !== "running") return false;
      const result = await this.d.podman.exec(["top", state.id, "pid"], { timeoutMs: 4000 });
      return result.code === 0 && result.stdout.trim().split(/\s+/).includes(String(pid));
    };
    if (!(await active()) || !allowed() || c.currentDriver === "none") throw Error("Process unavailable or permission revoked.");
    const hold = { until: Date.now() + minutes * 60000, pid };
    c.holdIdle(hold);
    const check = async () => {
      if (!this.live(c) || c.activity().hold !== hold) return;
      const running = Date.now() < hold.until && (await active().catch(() => false));
      if (c.activity().hold !== hold) return;
      if (!running) c.holdIdle();
      else setTimeout(() => void check(), Math.min(15000, Math.max(1, hold.until - Date.now()))).unref();
    };
    setTimeout(() => void check(), 15000).unref();
  }
  private prepare(c: Controller, k: string, a: Args, allowed: () => boolean): { preview: string; idle?: boolean; run: () => Promise<unknown> } {
    const id = c.meta.id,
      cfg = this.cfg(c),
      current = c.activity();
    if (k === "idle") {
      if (a.holdMinutes !== undefined) {
        const minutes = number(a.holdMinutes, 0, 1440),
          pid = a.pid === undefined ? undefined : number(a.pid, 2, 2147483647);
        if (!Number.isInteger(minutes) || (pid !== undefined && !Number.isInteger(pid))) throw Error("Use a whole number of minutes and a container PID.");
        return {
          preview: minutes
            ? "Suspend idle stopping for up to " + minutes + " minutes" + (pid ? " while PID " + pid + " is running." : ".")
            : "Restore normal idle stopping.",
          run: () => this.hold(c, minutes, pid, allowed),
        };
      }
      const minutes = number(a.minutes, 0, 10000);
      return {
        preview: `Idle stop: ${cfg.idleStopMinutes} → ${minutes} minutes (0 keeps running)`,
        run: async () => {
          this.sessions.saveIdle(c, minutes);
        },
      };
    }
    if (k === "model") {
      if (a.thinking !== undefined) {
        const level = text(a.thinking);
        if (!["off", "minimal", "low", "medium", "high", "xhigh"].includes(level)) throw Error("Unknown reasoning level.");
        return { preview: "Reasoning → " + level, idle: true, run: () => c.activeCall("set_thinking_level", { level }) };
      }
      const provider = text(a.provider),
        modelId = text(a.model);
      return {
        preview: (current.model ?? "Model") + " → " + provider + "/" + modelId + " · Future prompts use this provider.",
        idle: true,
        run: () => c.activeCall("set_model", { provider, modelId }),
      };
    }
    if (k === "ports") {
      const port = a.containerPort,
        host = a.remove === true ? undefined : (a.hostPort ?? null);
      if (!isTcpPort(port) || (host != null && !isTcpPort(host))) throw Error("Invalid port");
      return {
        preview: "TCP " + port + " → " + (host === undefined ? "remove" : "localhost " + (host ?? "automatic")),
        run: () => c.setPortForward(port, host),
      };
    }
    if (k === "network") {
      const network = a.mode;
      if (network !== "lan" && network !== "lan-allowlist" && network !== "full" && !(network === "wireguard" && cfg.wireGuardProfileId))
        throw Error("Invalid network or missing VPN.");
      return {
        preview: `Network: ${cfg.network} → ${network}. Replaces the worker after the run.`,
        idle: true,
        run: () => this.sessions.setContainerOverride(id, { ...c.meta.containerOverride, network }),
      };
    }
    if (k === "limits") {
      const cpus = number(a.cpus, 0.1, 256),
        memoryMb = number(a.memoryMb, 64, 1048576);
      return {
        preview: `CPU: ${cfg.cpus ?? "unlimited"} → ${cpus}. Memory: ${cfg.memoryMb ?? "unlimited"} → ${memoryMb} MB. Replaces the worker.`,
        idle: true,
        run: () => this.sessions.setContainerOverride(id, { ...c.meta.containerOverride, cpus, memoryMb }),
      };
    }
    if (k === "folder") {
      const rw = a.writable === true;
      return {
        preview: "Choose a folder to grant " + (rw ? "read/write" : "read-only") + " access. Mount changes apply after the run.",
        run: async () => {
          const folder = await this.d.chooseFolder?.(rw);
          if (!folder || !allowed()) throw Error("No folder granted.");
          await this.sessions.addGrant(id, folder, rw ? "rw" : "ro");
        },
      };
    }
    if (k === "install") {
      const packages = packageList("apt", a.packages);
      if (!packages.length) throw Error("Specify at least one APT package.");
      return {
        preview: "Install in this worker with APT: " + packages.join(", ") + ". Package scripts run inside the session container.",
        run: async () => {
          const plan = c.launchPlan(),
            worker = c.toolWorker();
          if (!plan || !worker || plan.runtime !== "container") throw Error("Running container required.");
          const error = await this.d.software.prepare(plan, worker.user, packages, true);
          if (error) throw Error(error);
        },
      };
    }
    if (k === "editTemplate") {
      const store = new TemplateStore(this.dir),
        draft = parseDraft(a.draft);
      const old = a.templateId ? store.get(text(a.templateId)) : null;
      return {
        preview:
          (old ? "Update profile template " + old.name : "Create profile template") +
          ". Other sessions can use this recipe.\n" +
          JSON.stringify(draft, null, 2),
        run: async () => store.save(draft, old ? { id: old.id, version: old.version } : undefined),
      };
    }
    if (k === "software") {
      const apt = packageList("apt", a.packages);
      return {
        preview: "Remember installed apt packages " + apt.join(", "),
        run: () => this.sessions.rememberApt(id, [...new Set([...(c.meta.rememberedApt ?? []), ...apt])]),
      };
    }
    if (k === "template") {
      const t = new TemplateStore(this.dir).get(text(a.templateId));
      return {
        preview: `Template: ${c.meta.template?.name ?? "legacy"} → ${t.name}. May download packages and replace this worker.`,
        idle: true,
        run: () => this.sessions.selectTemplate(id, t.id, t.version),
      };
    }
    throw Error("Unsupported setting.");
  }
}

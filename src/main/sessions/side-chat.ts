import { rm } from "node:fs/promises";
import type { FileRoot } from "@shared/types";
import { SideProject, copyPath, snapshotProject } from "./side-project";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { Activity, SideChat, SideAction, SideMessage, SideResult } from "@shared/collaboration";
import type { SessionController } from "./controller";
import type { SessionService } from "./session-service";
import { readTextNoFollow, assertContainedDir } from "../core/safe-fs";
import { writeJson, writeText } from "../core/json-store";
import type { Podman } from "../container/podman";
import { ContainerOverview } from "../container/overview";
import { newId } from "../app/paths";

function load(c: SessionController): SideChat[] {
  const path = join(c.paths.dir, "side-chats.json");
  if (!existsSync(path)) return [];
  const data = JSON.parse(readTextNoFollow(path, 16 * 1024 * 1024) ?? "null");
  if (
    !Array.isArray(data) ||
    !data.every(
      (d) =>
        d &&
        typeof d.id === "string" &&
        typeof d.title === "string" &&
        (d.copy == null || typeof d.copy === "boolean") &&
        Array.isArray(d.messages) &&
        d.messages.every(
          (m: SideMessage) =>
            m &&
            typeof m.text === "string" &&
            Number.isFinite(m.at) &&
            (m.model == null || typeof m.model === "string") &&
            (m.tools == null || (Array.isArray(m.tools) && m.tools.every((t) => typeof t === "string"))) &&
            (m.role === "user" || m.role === "assistant"),
        ),
    )
  )
    throw Error("Invalid side chat history.");
  return data;
}
function save(c: SessionController, chats: SideChat[]) {
  if (Buffer.byteLength(JSON.stringify(chats, null, 2)) > 15 * 1024 * 1024) throw Error("Side chat history full. Remove an old side chat first.");
  writeJson(join(c.paths.dir, "side-chats.json"), chats, 0o600);
}
export function sideContext(c: SessionController, a: Activity) {
  const now = Date.now();
  return {
    pico_parent_status: {
      ...a,
      tools: undefined,
      usage: undefined,
      traffic: undefined,
      processes: undefined,
      lastTokenSecondsAgo: a.lastToken && Math.round((now - a.lastToken) / 1000),
    },
    pico_parent_history: c.recentHistory(8, undefined, true),
    pico_parent_tool_output: a.tools.slice(0, 4).map((t) => ({
      ...t,
      elapsedSeconds: t.startedAt && Math.round((now - t.startedAt) / 1000),
      quietSeconds: t.updatedAt && Math.round((now - t.updatedAt) / 1000),
    })),
    pico_container_status: { usage: a.usage, traffic: a.traffic },
    pico_process_list: a.processes,
  };
}
export class SideChats {
  private overview: ContainerOverview;
  private samples = new WeakMap<SessionController, { at: number; value: Promise<Partial<Activity>> }>();
  private approvals = new Map<SessionController, { id: string; resolve: (allow: boolean) => void }>();
  private pending = new Map<SessionController, string>();
  constructor(
    private sessions: SessionService,
    private podman: Podman,
    private owner: string,
    private fileRoots: (sessionId: string) => FileRoot[],
  ) {
    this.overview = new ContainerOverview(podman);
  }
  private async sample(c: SessionController): Promise<Partial<Activity>> {
    const name = c.launchPlan()?.containerName;
    if (!name || c.meta.runtime !== "container" || c.currentDriver === "none") return {};
    const rows = await this.podman.listContainers("pico.root=" + this.owner);
    const row = rows.find((r) => r.name === name && r.labels["pico.root"] === this.owner && r.labels["pico.session"] === c.meta.id && r.state === "running");
    if (!row) return {};
    const [usage, network, ps] = await Promise.all([
      this.podman.stats(row.id),
      this.overview.networks([row]),
      this.podman.exec(["top", row.id, "pid", "pcpu", "etime", "comm"], { timeoutMs: 4000 }),
    ]);
    return { usage, traffic: network.get(row.id)?.traffic, processes: ps.code === 0 ? ps.stdout.slice(0, 1400) : undefined };
  }
  async activity(c: SessionController, sample = true): Promise<Activity> {
    if (c.currentDriver === "none") this.samples.delete(c);
    let cached = this.samples.get(c);
    if (sample && (!cached || Date.now() - cached.at > 5000)) {
      cached = { at: Date.now(), value: this.sample(c).catch(() => ({})) };
      this.samples.set(c, cached);
    }
    const stats = cached ? await Promise.race([cached.value, new Promise<{}>((r) => setTimeout(() => r({}), 1900))]) : {};
    if (!this.sessions.isCurrent(c)) throw Error("Session closed.");
    return { ...(c.currentDriver === "none" ? {} : stats), ...c.activity() };
  }
  async act(c: SessionController, action: SideAction): Promise<SideResult> {
    const chats = load(c);
    if (action.kind === "list") return { chats };
    if (action.kind === "watch") {
      c.watch = action.watch;
      return { chats };
    }
    if (action.kind === "approve") {
      const pending = this.approvals.get(c);
      if (this.pending.get(c) !== action.requestId || !pending || pending.id !== action.id) throw Error("Side approval expired.");
      pending.resolve(action.allow === true);
      return { chats };
    }
    if (action.kind === "cancel") {
      if (this.pending.get(c) === action.requestId) {
        this.approvals.get(c)?.resolve(false);
        this.pending.delete(c);
        // During startup there may be no ready RPC yet. The pending check still cancels the request.
        await c.activeCall("side_cancel", { requestId: action.requestId }, 3000).catch(() => {});
      }
      return { chats };
    }
    if (this.pending.has(c)) throw Error("A side question is already running.");
    const existing = chats.find((x) => x.id === action.id);
    if (action.id && !existing) throw Error("This side chat was deleted.");
    if (action.kind === "delete") {
      const rest = chats.filter((x) => x.id !== action.id);
      if (existing?.copy) await rm(copyPath(c, existing.id), { recursive: true, force: true });
      save(c, rest);
      return { chats: rest };
    }
    if (action.kind === "promote" && existing) {
      const s = await this.sessions.create({ title: existing.title, runtime: "container" }, async (paths, id) => {
        const check = () => {
          if (!this.sessions.isCurrent(c)) throw Error("Session closed.");
        };
        check();
        if (existing.copy) {
          const src = copyPath(c, existing.id);
          assertContainedDir(src, c.paths.dir);
          await snapshotProject(src, paths.workspace, check);
          check();
        }
        const header = { type: "session", version: 3, id, cwd: "/workspace", timestamp: new Date().toISOString() };
        let parentId: string | null = null;
        const origin: SideMessage = {
          role: "user",
          at: existing.messages[0]?.at ?? Date.now(),
          text:
            "Promoted from " +
            c.meta.title +
            ". " +
            (existing.copy ? "Files from the private side workspace are in /workspace." : "The original workspace and grants remain in the parent session."),
        };
        const entries = [origin, ...existing.messages].map((m) => {
          const id = newId(),
            timestamp = new Date(m.at).toISOString();
          const entry = { type: "custom_message", customType: "Side chat · " + m.role, id, parentId, timestamp, content: m.text, display: true };
          parentId = id;
          return entry;
        });
        writeText(join(paths.pi, id + ".jsonl"), [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n", 0o600);
      });
      return { chats, promoted: s.id };
    }
    if (
      action.kind !== "ask" ||
      typeof action.text !== "string" ||
      !action.text.trim() ||
      action.text.length > 12000 ||
      typeof action.requestId !== "string" ||
      !action.requestId ||
      action.requestId.length > 128 ||
      typeof action.model !== "string"
    )
      throw Error("Enter a question up to 12,000 characters.");
    if (existing?.copy && !existsSync(copyPath(c, existing.id))) throw Error("The private workspace for this chat is missing.");
    if (c.meta.archived) throw Error("Reopen the session before asking.");
    const { text, requestId, model } = action;
    const mode = action.mode === "work" ? "work" : "ask";
    const sideId = existing?.id ?? newId();
    const copy = existing?.copy === true || (mode === "work" && action.copy === true);
    this.pending.set(c, requestId);
    const check = () => {
      if (!this.sessions.isCurrent(c) || this.pending.get(c) !== requestId || c.meta.archived) throw Error("Side question cancelled.");
    };
    const approve = async (description: string) => {
      check();
      if (this.approvals.has(c)) throw Error("A side approval is already open.");
      const id = newId();
      const allowed = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => finish(false), 120000);
        const finish = (answer: boolean) => {
          clearTimeout(timer);
          if (this.approvals.get(c)?.id === id) this.approvals.delete(c);
          resolve(answer);
        };
        this.approvals.set(c, { id, resolve: finish });
        c.sideProgress({ requestId, approval: { id, description } });
      });
      check();
      if (!allowed) throw Error("The user declined this action or the approval expired. Do not retry it.");
    };
    try {
      if (c.currentDriver === "none") {
        await c.ensureRpc();
        check();
      }
      const project = new SideProject(
        c,
        () => this.fileRoots(c.meta.id),
        mode === "work",
        copy ? copyPath(c, sideId) : undefined,
        action.trustSession !== true,
        approve,
        check,
      );
      const user: SideMessage = { role: "user", text, at: Date.now() };
      const result = await c.sideCall<SideMessage>(requestId, async () => {
        const access = await project.prepare();
        check();
        if (copy && !existing?.copy) {
          // A cancelled Work request may already have edited this copy. Keep it
          // reachable from history even if inference fails before the final text.
          const record = existing ?? { id: sideId, title: text.trim().slice(0, 68), updatedAt: Date.now(), messages: [] };
          save(c, [{ ...record, copy: true }, ...load(c).filter((t) => t.id !== sideId)]);
        }
        const activity = await this.activity(c);
        check();
        return {
          params: {
            model,
            mode,
            access,
            thinking: action.thinking,
            text,
            context: sideContext(c, activity),
            history: existing?.messages.slice(-12).map((m) => ({ role: m.role, text: m.text.slice(-3200), at: m.at })) ?? [],
          },
          read: async (name, args) => {
            check();
            if (access.names.includes(name)) return project.run(name, args);
            const before = typeof args.before === "string" ? args.before : undefined;
            if (name === "pico_parent_history") return c.recentHistory(10, before, true);
            const context = sideContext(c, await this.activity(c, name === "pico_process_list" || name === "pico_container_status"));
            check();
            if (!Object.hasOwn(context, name)) throw Error("Unsupported read-only lookup.");
            return context[name as keyof typeof context];
          },
        };
      });
      check();
      if (typeof result?.text !== "string" || !result.text.trim()) throw Error("No answer from the side model.");
      const next = load(c);
      const chat =
        existing || copy
          ? next.find((x) => x.id === sideId)
          : { id: sideId, title: text.trim().slice(0, 68), updatedAt: Date.now(), messages: [] as SideMessage[] };
      if (!chat) throw Error("Side chat was deleted.");
      chat.messages.push(user, {
        role: "assistant",
        text: result.text.slice(0, 64000),
        mode,
        tools: Array.isArray(result.tools)
          ? result.tools
              .filter((t) => typeof t === "string")
              .slice(0, 100)
              .map((t) => t.slice(0, 240))
          : undefined,
        at: Date.now(),
        model: typeof result.model === "string" ? result.model : undefined,
        cost: Number(result.cost) || 0,
        tokens: Number(result.tokens) || 0,
      });
      chat.updatedAt = Date.now();
      const all = [chat, ...next.filter((x) => x.id !== chat.id)];
      save(c, all);
      return { chats: all, id: chat.id };
    } finally {
      if (this.pending.get(c) === requestId) {
        this.approvals.get(c)?.resolve(false);
        this.pending.delete(c);
      }
    }
  }
}

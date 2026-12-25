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
        Array.isArray(d.messages) &&
        d.messages.every((m: SideMessage) => m && typeof m.text === "string" && (m.role === "user" || m.role === "assistant")),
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
  private pending = new Map<SessionController, string>();
  constructor(
    private sessions: SessionService,
    private podman: Podman,
    private owner: string,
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
    if (action.kind === "cancel") {
      if (this.pending.get(c) === action.requestId) {
        this.pending.delete(c);
        await c.activeCall("side_cancel", { requestId: action.requestId }, 3000).catch(() => {});
      }
      return { chats };
    }
    const existing = chats.find((x) => x.id === action.id);
    if (action.id && !existing) throw Error("This side chat was deleted.");
    if (action.kind === "delete") {
      const rest = chats.filter((x) => x.id !== action.id);
      save(c, rest);
      return { chats: rest };
    }
    if (action.kind === "promote" && existing) {
      const s = await this.sessions.create({ title: existing.title, runtime: "container" });
      if (!this.sessions.isCurrent(c)) throw Error("Session closed.");
      const dest = this.sessions.controller(s.id);
      assertContainedDir(dest.paths.pi, dest.paths.dir);
      const header = { type: "session", version: 3, id: s.id, cwd: "/workspace", timestamp: new Date().toISOString() };
      let parentId: string | null = null;
      const entries = existing.messages.map((m) => {
        const id = newId(),
          timestamp = new Date(m.at).toISOString();
        const entry = { type: "custom_message", customType: "Side chat · " + m.role, id, parentId, timestamp, content: m.text, display: true };
        parentId = id;
        return entry;
      });
      writeText(join(dest.paths.pi, s.id + ".jsonl"), [header, ...entries].map((e) => JSON.stringify(e)).join("\n") + "\n", 0o600);
      return { chats, promoted: s.id };
    }
    if (
      action.kind !== "ask" ||
      typeof action.text !== "string" ||
      !action.text.trim() ||
      action.text.length > 12000 ||
      !action.requestId ||
      typeof action.model !== "string"
    )
      throw Error("Enter a question up to 12,000 characters.");
    if (this.pending.has(c)) throw Error("A side question is already running.");
    if (c.meta.archived) throw Error("Reopen the session before asking.");
    const { text, requestId, model } = action;
    this.pending.set(c, requestId);
    const check = () => {
      if (!this.sessions.isCurrent(c) || this.pending.get(c) !== requestId || c.meta.archived) throw Error("Side question cancelled.");
    };
    try {
      const activity = await this.activity(c);
      check();
      const user: SideMessage = { role: "user", text, at: Date.now() };
      const result = await c.sideCall<SideMessage>(
        requestId,
        {
          model,
          text,
          context: sideContext(c, activity),
          history: existing?.messages.slice(-8).map((m) => ({ role: m.role, text: m.text.slice(-1400) })) ?? [],
        },
        async (name, before) => {
          check();
          if (name === "pico_parent_history") return c.recentHistory(10, before, true);
          const context = sideContext(c, await this.activity(c, name === "pico_process_list" || name === "pico_container_status"));
          check();
          if (!Object.hasOwn(context, name)) throw Error("Unsupported read-only lookup.");
          return context[name as keyof typeof context];
        },
      );
      check();
      if (typeof result?.text !== "string" || !result.text.trim()) throw Error("No answer from the side model.");
      const next = load(c);
      const chat = existing
        ? next.find((x) => x.id === existing.id)
        : { id: newId(), title: text.trim().slice(0, 68), updatedAt: Date.now(), messages: [] as SideMessage[] };
      if (!chat) throw Error("Side chat was deleted.");
      chat.messages.push(user, {
        role: "assistant",
        text: result.text.slice(0, 64000),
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
      if (this.pending.get(c) === requestId) this.pending.delete(c);
    }
  }
}

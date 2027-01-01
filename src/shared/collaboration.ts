import type { AccessMode, Decision, SessionSummary, ContainerUsage, ContainerTraffic } from "./types";

export const localActions = {
  info: "Inspect this session",
  model: "Model and reasoning",
  idle: "Idle timeout",
  ports: "Forward local ports",
  limits: "CPU and memory",
  network: "Network access",
  install: "Install APT packages",
  software: "Remember installed packages",
  template: "Switch container template",
  editTemplate: "Create or update templates",
  folder: "Request a linked folder",
} as const;
export type LocalAction = keyof typeof localActions;
export const peerActions = { discover: "Discover", read: "Read", send: "Communicate", steer: "Allow agent steering", manage: "Manage settings" } as const;
export type PeerAction = keyof typeof peerActions;
export type PeerTarget = "all" | "same" | `group:${string}` | `session:${string}`;
export type Rule = { target: PeerTarget } & Record<PeerAction, Decision>;
export const offRule = (target: PeerTarget): Rule => ({ target, discover: "deny", read: "deny", send: "deny", steer: "deny", manage: "deny" });
export interface PicoSettings extends Record<LocalAction, Decision> {
  disabled: boolean;
  includeSoftware: boolean;
  includeNetwork: boolean;
  includeResources: boolean;
  guide: boolean;
  reminder: boolean;
  instructions: string;
  instructionsPaused: boolean;
  basePrompt: string;
  shareInstructions: boolean;
  rules: Rule[];
  loop: "off" | "warn" | "pause";
  exchanges: number;
  tokenBudget: number;
  costBudget: number;
  paused: boolean;
  sideModel: string;
}
export const PICO_DEFAULTS: PicoSettings = {
  disabled: false,
  includeSoftware: false,
  includeNetwork: false,
  includeResources: false,
  guide: false,
  reminder: false,
  instructions: "",
  instructionsPaused: false,
  basePrompt: "",
  shareInstructions: false,
  info: "deny",
  model: "deny",
  idle: "deny",
  ports: "deny",
  limits: "deny",
  network: "deny",
  software: "deny",
  install: "deny",
  template: "deny",
  editTemplate: "deny",
  folder: "deny",
  rules: [],
  loop: "warn",
  exchanges: 12,
  tokenBudget: 0,
  costBudget: 0,
  paused: false,
  sideModel: "",
};
export type SharedMode = AccessMode | "off";
export interface GroupWorkspace {
  enabled: boolean;
  notify: boolean;
  /** Applies on entry only. A missing member grant always means off. */
  defaultMode: SharedMode;
  access: Record<string, AccessMode>;
}
export interface SessionGroup {
  id: string;
  name: string;
  color: string;
  icon: string;
  collapsed: boolean;
  pinned: boolean;
  members: string[];
  workspace?: GroupWorkspace;
}
export type AuditItem = {
  deliveryId?: string;
  at: number;
  approval?: "once" | "auto";
  undoIdle?: { from: number; to: number };
  from: string;
  to?: string;
  action: string;
  detail: string;
};
export type AgentDelivery = "followUp" | "steer";
export interface IncomingMessage {
  deliveryId: string;
  from: string;
  to: string;
  sender: string;
  message: string;
  delivery: AgentDelivery;
  postponed: boolean;
  reviewId?: string;
  status: string;
}
export type DeliveryChange = { action: "cancel" | "postpone" | "resume" | "steer" | "followUp" } | { action: "approve"; reviewId: string };
export type CollaborationSnapshot = Collaboration & { inbox: IncomingMessage[] };
export type Collaboration = {
  profileId: string;
  groups: SessionGroup[];
  defaults: PicoSettings;
  overrides: Record<string, Partial<PicoSettings>>;
  audit: AuditItem[];
  untrusted?: boolean;
};
export type GroupChange =
  | { kind: "create"; name: string; sessionId?: string; workspace?: GroupWorkspace; icon?: string; color?: string }
  | { kind: "moveMany"; id: string | null; sessionIds: string[] }
  | { kind: "move"; id: string | null; sessionId: string; before?: string }
  | { kind: "group"; id: string; patch: Partial<Pick<SessionGroup, "name" | "color" | "icon" | "collapsed" | "pinned" | "workspace">> }
  | { kind: "remove"; id: string }
  | { kind: "order"; id: string; before?: string };
export type PicoChange =
  | GroupChange
  | { kind: "policy"; sessionId: string | null; patch: Partial<PicoSettings>; reset?: (keyof PicoSettings)[] }
  | { kind: "resume"; sessionId: string }
  | { kind: "undoIdle"; at: number; sessionId: string };
export function changesGroupAccess(change: PicoChange): change is GroupChange {
  return (
    change.kind === "move" ||
    change.kind === "moveMany" ||
    change.kind === "create" ||
    change.kind === "remove" ||
    (change.kind === "group" && !!change.patch.workspace)
  );
}
export const effectivePico = (p: Collaboration, id: string): PicoSettings => ({ ...p.defaults, ...(Object.hasOwn(p.overrides, id) ? p.overrides[id] : {}) });
export const groupFor = (p: Pick<Collaboration, "groups">, id: string) => p.groups.find((g) => g.members.includes(id));
export function sharedWorkspace(p: Pick<Collaboration, "groups">, session: Pick<SessionSummary, "id" | "runtime">) {
  if (session.runtime !== "container") return;
  const group = groupFor(p, session.id);
  const ws = group?.workspace;
  if (!group || !ws?.enabled || !Object.hasOwn(ws.access, session.id)) return;
  const mode = ws.access[session.id];
  if (mode === "ro" || mode === "rw") return { id: group.id, mode, notify: ws.notify };
}

function workspaceSettings(ws: GroupWorkspace, members: string[]): GroupWorkspace {
  if (
    !ws ||
    typeof ws.enabled !== "boolean" ||
    typeof ws.notify !== "boolean" ||
    !["off", "ro", "rw"].includes(ws.defaultMode) ||
    !ws.access ||
    typeof ws.access !== "object" ||
    Array.isArray(ws.access)
  )
    throw Error("Invalid shared workspace settings.");
  const ids = new Set(members);
  for (const [id, mode] of Object.entries(ws.access)) {
    if (!ids.has(id) || (mode !== "ro" && mode !== "rw")) throw Error("Check group membership and workspace access again.");
  }
  return { enabled: ws.enabled, notify: ws.notify, defaultMode: ws.defaultMode, access: ws.enabled ? { ...ws.access } : {} };
}
export function peerDecision(p: Collaboration, source: string, dest: string, action: PeerAction): Decision {
  if (source === dest || effectivePico(p, dest).disabled) return "deny";
  const group = groupFor(p, dest)?.id;
  const s = effectivePico(p, source);
  if (s.disabled) return "deny";
  const rules = s.rules;
  const targets = [`session:${dest}`, ...(group ? [`group:${group}`, ...(groupFor(p, source)?.id === group ? ["same"] : [])] : []), "all"];
  for (const t of targets) {
    const r = rules.find((r) => r.target === t);
    if (r) return action === "steer" && r.send === "deny" ? "deny" : (r[action] ?? "deny");
  }
  return "deny";
}
export const enabledTools = (s: PicoSettings) =>
  s.disabled
    ? []
    : [
        ...(s.info !== "deny" ? ["pico_info"] : []),
        ...(Object.keys(localActions).some((k) => k !== "info" && s[k as LocalAction] !== "deny") ? ["pico_request"] : []),
        ...Object.keys(peerActions)
          .filter((a) => a !== "steer" && s.rules.some((r) => r[a as PeerAction] !== "deny"))
          .map((a) => "pico_" + a),
      ];
export function moveGroup(groups: SessionGroup[], change: GroupChange, newId: string): SessionGroup[] {
  const list = structuredClone(groups);
  if (change.kind === "create") {
    const name = change.name.trim().slice(0, 80);
    if (!name) throw Error("Choose a group name.");
    const workspace = change.workspace && workspaceSettings(change.workspace, []);
    list.push({
      id: newId,
      name,
      icon: change.icon?.slice(0, 20) || "folder",
      color: change.color?.slice(0, 20) || "orange",
      collapsed: false,
      pinned: false,
      members: [],
      workspace,
    });
    if (!change.sessionId) return list;
    return moveGroup(list, { kind: "move", sessionId: change.sessionId, id: newId }, newId);
  }
  const g = list.find((x) => x.id === change.id);
  if (!g && change.id !== null) throw Error("Group no longer exists.");
  if (change.kind === "move" || change.kind === "moveMany") {
    if (change.kind === "move" && change.sessionId === change.before) return list;
    const ids = new Set(change.kind === "move" ? [change.sessionId] : change.sessionIds);
    const ws = g?.workspace;
    if (g && ws?.enabled && ws.defaultMode !== "off") {
      const current = new Set(g.members);
      for (const id of ids) if (!current.has(id)) ws.access[id] = ws.defaultMode;
    }
    for (const x of list) {
      x.members = x.members.filter((m) => !ids.has(m));
      if (x !== g && x.workspace) for (const id of ids) delete x.workspace.access[id];
    }
    if (g) {
      const i = change.kind === "move" ? g.members.indexOf(change.before ?? "") : -1;
      g.members.splice(i < 0 ? g.members.length : i, 0, ...ids);
    }
  } else if (g) {
    if (change.kind === "remove") return list.filter((x) => x !== g);
    if (change.kind === "order") {
      if (change.id === change.before) return list;
      list.splice(list.indexOf(g), 1);
      const i = list.findIndex((x) => x.id === change.before);
      list.splice(i < 0 ? list.length : i, 0, g);
    }
    if (change.kind === "group") {
      const b = change.patch;
      if (b.name?.trim()) g.name = b.name.trim().slice(0, 80);
      if (b.color) g.color = b.color.slice(0, 20);
      if (b.icon) g.icon = b.icon.slice(0, 20);
      if (typeof b.collapsed === "boolean") g.collapsed = b.collapsed;
      if (typeof b.pinned === "boolean") g.pinned = b.pinned;
      if (b.workspace !== undefined) g.workspace = workspaceSettings(b.workspace, g.members);
    }
  }
  return list;
}
export function moveImpacts(p: Collaboration, changes: GroupChange, sessions: SessionSummary[], createdInGroup = false) {
  const next = { ...p, groups: moveGroup(p.groups, changes, "_new") };
  const changed: string[] = [];
  if (changes.kind === "remove" && p.groups.find((g) => g.id === changes.id)?.workspace)
    changed.push("The group will be removed. Its files will stay in this profile under shared/" + changes.id + ".");
  const affected =
    changes.kind === "moveMany"
      ? changes.sessionIds
      : changes.kind === "remove" || changes.kind === "group"
        ? (p.groups.find((g) => g.id === changes.id)?.members ?? [])
        : "sessionId" in changes && changes.sessionId
          ? [changes.sessionId]
          : [];
  if (!affected.length) return changed;
  const ids = new Set(affected);
  const moved = sessions.filter((s) => ids.has(s.id));
  let interrupts = false;
  for (const s of moved) {
    const before = sharedWorkspace(p, s),
      after = sharedWorkspace(next, s);
    if (before?.id === after?.id && before?.mode === after?.mode) continue;
    const interrupt = before && s.status !== "stopped" && (before.id !== after?.id || before.mode === "rw");
    if (interrupt) interrupts = true;
    if (createdInGroup || (changes.kind === "group" && !interrupt)) continue;
    const describe = (data: Collaboration, grant: typeof before) =>
      grant ? groupFor(data, s.id)!.name + (grant.mode === "rw" ? " (read & write)" : " (read-only)") : "Off";
    changed.push(s.title + " · /shared · " + describe(p, before) + " → " + describe(next, after));
  }
  if (interrupts) changed.unshift("Reducing access will interrupt affected containers, including background commands.");
  if (changes.kind === "group") return changed;
  for (const a of sessions)
    for (const b of ids.has(a.id) ? sessions : moved) {
      if (a.id === b.id) continue;
      const actions = (Object.keys(peerActions) as PeerAction[]).flatMap((k) => {
        const before = peerDecision(p, a.id, b.id, k),
          after = peerDecision(next, a.id, b.id, k);
        return before === after ? [] : [peerActions[k] + " " + before + " → " + after];
      });
      if (actions.length) changed.push(a.title + " → " + b.title + " · " + actions.join(", "));
    }
  return changed;
}
export const sessionRef = (s: Pick<SessionSummary, "id" | "title">) => `@[${s.title.replace(/[\]\r\n]/g, " ").slice(0, 90)}](pico://session/${s.id})`;
export type SideMode = "ask" | "work";
export type SideProgress = { requestId: string; activity?: string; delta?: string; approval?: { id: string; description: string } };
export type SideMessage = {
  role: "user" | "assistant";
  text: string;
  at: number;
  mode?: SideMode;
  tools?: string[];
  tokens?: number;
  cost?: number;
  model?: string;
};
export type SideChat = { id: string; title: string; copy?: boolean; messages: SideMessage[]; updatedAt: number };
export type Watch = "output" | "finish";
export interface Activity {
  status: string;
  model?: string;
  streamingText?: string;
  lastToken?: number;
  lastOutput?: number;
  retry?: string;
  waiting?: string;
  isCompacting: boolean;
  tools: { id: string; name: string; args: string; partial?: string; startedAt?: number; updatedAt?: number }[];
  hold?: { until: number; pid?: number };
  watch?: Watch;
  sampledAt: number;
  usage?: ContainerUsage;
  traffic?: ContainerTraffic;
  processes?: string;
  lastError?: string;
}
export type SideAction =
  | { kind: "list" }
  | { kind: "delete"; id: string }
  | { kind: "cancel"; requestId: string }
  | { kind: "watch"; watch?: Watch }
  | { kind: "approve"; requestId: string; id: string; allow: boolean }
  | { kind: "ask"; id?: string; requestId: string; text: string; model: string; mode?: SideMode; thinking?: string; copy?: boolean; trustSession?: boolean }
  | { kind: "promote"; id: string };
export interface SideResult {
  chats: SideChat[];
  id?: string;
  promoted?: string;
}

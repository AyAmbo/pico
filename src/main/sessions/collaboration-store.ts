import { join } from "node:path";
import {
  type Collaboration,
  type PicoChange,
  type PicoSettings,
  PICO_DEFAULTS,
  moveGroup,
  effectivePico,
  peerActions,
  type AuditItem,
} from "@shared/collaboration";
import { readJsonRaw, writeJson } from "../core/json-store";
import { signCollaboration } from "../policy/grant-approval";
import { newId } from "../app/paths";
import { groupRoot } from "./layout";

// An unsigned import can preserve the visual layout, never its permissions.
function importedGroups(input: Collaboration["groups"]): Collaboration["groups"] {
  const ids = new Set<string>(),
    members = new Set<string>();
  const valid = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,100}$/.test(id);
  if (!Array.isArray(input)) return [];
  return input.flatMap((g) => {
    if (!g || !valid(g.id) || ids.has(g.id) || typeof g.name !== "string" || !g.name.trim() || !Array.isArray(g.members)) return [];
    ids.add(g.id);
    return [
      {
        id: g.id,
        name: g.name.slice(0, 80),
        icon: valid(g.icon) ? g.icon : "folder",
        color: valid(g.color) ? g.color : "orange",
        collapsed: g.collapsed === true,
        pinned: g.pinned === true,
        workspace: g.workspace ? { enabled: false, defaultMode: "off" as const, notify: false, access: {} } : undefined,
        members: g.members.filter((id) => valid(id) && !members.has(id) && members.add(id)),
      },
    ];
  });
}
function validate(value: Partial<PicoSettings>) {
  for (const [k, v] of Object.entries(value)) {
    if (!Object.hasOwn(PICO_DEFAULTS, k) || typeof v !== typeof PICO_DEFAULTS[k as keyof PicoSettings]) throw Error("Invalid pico setting");
    switch (k) {
      case "rules":
        if (
          !Array.isArray(v) ||
          v.length > 1000 ||
          new Set(v.map((r) => r?.target)).size !== v.length ||
          v.some(
            (r) =>
              !r ||
              typeof r.target !== "string" ||
              !/^(all|same|(?:session|group):[\w-]+)$/.test(r.target) ||
              Object.keys(peerActions).some(
                (a) => !(a === "steer" && r.steer === undefined) && !["deny", "ask", "allow"].includes(r[a as keyof typeof peerActions]),
              ),
          )
        )
          throw Error("Invalid session rule");
        break;
      case "instructions":
      case "basePrompt":
        break;
      case "sideModel":
        if (String(v).length > 3000) throw Error("Value too long");
        break;
      case "loop":
        if (!["off", "warn", "pause"].includes(String(v))) throw Error("Invalid loop mode");
        break;
      case "tokenBudget":
      case "costBudget":
      case "exchanges":
        if (!Number.isFinite(v) || (k !== "costBudget" && !Number.isSafeInteger(v)) || Number(v) < (k === "exchanges" ? 1 : 0) || Number(v) > 1e12)
          throw Error("Invalid limit");
        break;
      default:
        if (typeof v === "string" && !["deny", "ask", "allow"].includes(v)) throw Error("Invalid permission");
    }
  }
}
export class CollaborationStore {
  private readonly path: string;
  data: Collaboration;
  constructor(
    private readonly dir: string,
    profileId: string,
  ) {
    this.path = join(dir, "collaboration.json");
    const saved = readJsonRaw<{ data: Collaboration; signature: string }>(this.path);
    this.data = { profileId, groups: [], defaults: { ...PICO_DEFAULTS }, overrides: {}, audit: [] };
    if (!saved?.data) return;
    const d = saved.data;
    // Keep imported layout portable. Authority, including group membership, is machine-bound.
    if (d.profileId === profileId && saved.signature === signCollaboration(profileId, d)) {
      this.data = { ...d, defaults: { ...PICO_DEFAULTS, ...d.defaults } };
      // Existing profiles predate the separate steering permission.
      for (const p of [this.data.defaults, ...Object.values(this.data.overrides)]) for (const rule of p.rules ?? []) rule.steer ??= "deny";
      // Notes previously required an active guide. Keep dormant notes dormant.
      if (!Object.hasOwn(d.defaults, "instructionsPaused")) {
        const inactive = (s: PicoSettings) => !!s.instructions && (!s.guide || s.disabled);
        this.data.defaults.instructionsPaused = inactive(d.defaults);
        for (const [id, p] of Object.entries(this.data.overrides)) {
          const paused = inactive(effectivePico(this.data, id));
          if (paused !== this.data.defaults.instructionsPaused || p.instructions !== undefined) p.instructionsPaused = paused;
        }
      }
    } else {
      this.data.groups = importedGroups(d.groups);
      this.data.untrusted = true;
    }
  }
  private save(d: Collaboration) {
    const clean = JSON.parse(JSON.stringify(d)) as Collaboration;
    const saved = { data: clean, signature: signCollaboration(clean.profileId, clean) };
    // Keep the entire signed store readable by readJsonRaw after a large edit.
    if (Buffer.byteLength(JSON.stringify(saved, null, 2)) >= 16 * 1024 * 1024)
      throw Error("The combined profile settings exceed the portable store size. Shorten instructions or remove unused overrides.");
    writeJson(this.path, saved, 0o600);
    this.data = clean;
  }
  settings(id: string) {
    return effectivePico(this.data, id);
  }
  edit(change: Exclude<PicoChange, { kind: "undoIdle" }>) {
    const d = structuredClone(this.data);
    if (change.kind === "policy") {
      validate(change.patch);
      for (const rule of change.patch.rules ?? []) rule.steer ??= "deny";
      if (change.sessionId) {
        const id = change.sessionId;
        const next = { ...(Object.hasOwn(d.overrides, id) ? d.overrides[id] : {}), ...change.patch };
        for (const k of change.reset ?? []) delete next[k];
        d.overrides = { ...d.overrides, [id]: next };
      } else d.defaults = { ...d.defaults, ...change.patch };
      delete d.untrusted;
    } else if (change.kind === "resume") {
      const id = change.sessionId;
      d.overrides = { ...d.overrides, [id]: { ...(Object.hasOwn(d.overrides, id) ? d.overrides[id] : {}), paused: false } };
    } else {
      d.groups = moveGroup(d.groups, change, newId());
      const target = change.kind === "create" ? d.groups.at(-1) : d.groups.find((g) => g.id === change.id);
      if (target?.workspace?.enabled && (change.kind === "create" || (change.kind === "group" && change.patch.workspace))) groupRoot(this.dir, target.id, "rw");
    }
    this.save(d);
    return this.data;
  }
  record(entry: Omit<AuditItem, "at">) {
    this.save({ ...this.data, audit: [{ ...entry, detail: entry.detail.slice(0, 320), at: Date.now() }, ...this.data.audit].slice(0, 150) });
  }
  forget(id: string) {
    const d = structuredClone(this.data);
    delete d.overrides[id];
    for (const group of d.groups) {
      group.members = group.members.filter((m) => m !== id);
      if (group.workspace) delete group.workspace.access[id];
    }
    for (const p of [d.defaults, ...Object.values(d.overrides)]) if (p.rules) p.rules = p.rules.filter((r) => r.target !== "session:" + id);
    this.save(d);
  }
}

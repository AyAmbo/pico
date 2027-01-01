import { existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { signCollaboration } from "../policy/grant-approval";
import { basename, join } from "node:path";
import type { RuntimeKind, SessionMeta } from "@shared/types";
import { parseTemplate, packageList } from "@shared/templates";
import { sanitizePortForwards } from "@shared/ports";
import { sanitizeOverride } from "@shared/policy";
import { readJsonRaw, writeJson } from "../core/json-store";
import { assertContainedDir } from "../core/safe-fs";
import { ensureSessionDirs, sessionPaths } from "./layout";

export function newSessionMeta(id: string, runtime: RuntimeKind, title?: string): SessionMeta {
  const now = new Date().toISOString();
  return {
    id,
    title: title?.trim() || "New session",
    titleIsAuto: !title?.trim(),
    createdAt: now,
    updatedAt: now,
    archived: false,
    pinned: false,
    runtime,
    unread: false,
    policyOverride: {},
    containerOverride: {},
    portForwards: [],
  };
}

/** session.json comes from the profile folder (possibly imported): accept only well-typed fields. */
function approveModels(dir: string, id: string, value: unknown) {
  return signCollaboration(basename(dir), { purpose: "models", id, value });
}
function sanitize(raw: unknown, id: string, dir: string): SessionMeta | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  const str = (v: unknown, max = 2000) => (typeof v === "string" ? v.slice(0, max) : undefined);
  const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : undefined);
  const obj = <T>(v: unknown): T => (v && typeof v === "object" && !Array.isArray(v) ? (v as T) : ({} as T));
  const base = newSessionMeta(id, m.runtime === "host" ? "host" : "container");
  let template, rememberedApt;
  let templateInvalid = m.templateInvalid === true || undefined;
  try {
    if (m.template !== undefined) template = parseTemplate(m.template);
  } catch {
    // Never silently replace a managed worker with a legacy one.
    templateInvalid = true;
  }
  try {
    if (m.rememberedApt !== undefined) rememberedApt = packageList("apt", m.rememberedApt);
  } catch {
    rememberedApt = undefined;
  }
  const selection = obj<NonNullable<SessionMeta["initialSelection"]>>(m.initialSelection);
  const provider = str(selection.provider, 200);
  const modelId = str(selection.modelId, 300);
  const thinkingLevel = str(selection.thinkingLevel, 24);
  const access = obj<NonNullable<SessionMeta["modelAccess"]>>(m.modelAccess);
  const primary = str(m.modelPrimary, 520);
  const approved = (primary || m.modelAccess) && m.modelsApproval === approveModels(dir, id, { primary, access: m.modelAccess });
  const legacy = m.legacyModels as SessionMeta["legacyModels"];
  const created = date(m.createdAt) ?? new Date(0).toISOString();
  return {
    ...base,
    title: str(m.title, 500)?.trim() || base.title,
    titleIsAuto: m.titleIsAuto === true,
    createdAt: created,
    updatedAt: date(m.updatedAt) ?? created,
    lastUsedAt: date(m.lastUsedAt),
    cleanupUncertain:
      m.cleanupUncertain === true ||
      !date(m.createdAt) ||
      !date(m.updatedAt) ||
      (m.lastUsedAt !== undefined && !date(m.lastUsedAt)) ||
      m.id !== id ||
      !["host", "container"].includes(String(m.runtime)) ||
      typeof m.pinned !== "boolean" ||
      typeof m.archived !== "boolean" ||
      undefined,
    lastViewedAt: date(m.lastViewedAt),
    archived: m.archived === true,
    pinned: m.pinned === true,
    unread: m.unread === true,
    parentId: str(m.parentId, 200),
    activeTranscript: str(m.activeTranscript, 300),
    initialSelection:
      provider && modelId ? { provider, modelId, thinkingLevel: thinkingLevel && /^[a-z0-9_-]+$/i.test(thinkingLevel) ? thinkingLevel : undefined } : undefined,
    modelPrimary: approved ? primary : undefined,
    modelAccess:
      approved && ["selected", "all"].includes(access.mode) && Array.isArray(access.additional)
        ? { mode: access.mode, additional: access.additional.filter((k) => typeof k === "string") }
        : undefined,
    policyOverride: sanitizeOverride(m.policyOverride),
    template,
    templateInvalid,
    rememberedApt,
    legacyModels: typeof legacy?.stamp === "string" && typeof legacy.endpoints === "string" ? { stamp: legacy.stamp, endpoints: legacy.endpoints } : undefined,
    containerOverride: obj<SessionMeta["containerOverride"]>(m.containerOverride),
    portForwards: sanitizePortForwards(m.portForwards),
    leafId: m.leafId === null ? null : str(m.leafId, 200),
    restoreExactLeaf: m.restoreExactLeaf === true || undefined,
    pendingMountChange: m.pendingMountChange === true,
    hostApproval: str(m.hostApproval, 64),
    lastPreview: str(m.lastPreview, 2000),
    model: str(m.model, 300),
  };
}

/** Session metadata on disk: <profile>/sessions/<id>/session.json */
export class SessionStore {
  constructor(private readonly profileDir: string) {}

  list(): SessionMeta[] {
    const dir = join(this.profileDir, "sessions");
    if (!existsSync(dir)) return [];
    const out: SessionMeta[] = [];
    for (const id of readdirSync(dir)) {
      const p = sessionPaths(this.profileDir, id);
      try {
        // Symlinked session folders (e.g. from an imported profile) are ignored.
        if (!lstatSync(p.dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const m = sanitize(readJsonRaw<unknown>(p.meta), id, this.profileDir);
      if (m) out.push(m);
    }
    return out;
  }

  get(id: string): SessionMeta | null {
    const p = sessionPaths(this.profileDir, id);
    if (!lstatSync(p.dir, { throwIfNoEntry: false })?.isDirectory()) return null;
    return sanitize(readJsonRaw<unknown>(p.meta), id, this.profileDir);
  }

  /** Yield between sessions so a background estimate never synchronously lists the whole profile. */
  async *metricFiles() {
    const sessions = await readdir(join(this.profileDir, "sessions"), { withFileTypes: true });
    for (const entry of sessions) {
      if (!entry.isDirectory()) continue;
      const { state } = sessionPaths(this.profileDir, entry.name);
      const dir = await lstat(state).catch(() => undefined);
      if (dir?.isDirectory() && this.get(entry.name)) yield join(state, "metrics.jsonl");
    }
  }

  /** Cleanup requires intact metadata. Never act on the fallback dates or
   * runtime used to make a partially imported session readable in the UI. */
  forCleanup(id: string): SessionMeta | null {
    const p = sessionPaths(this.profileDir, id);
    if (!lstatSync(p.dir, { throwIfNoEntry: false })?.isDirectory() || !lstatSync(p.meta, { throwIfNoEntry: false })?.isFile()) return null;
    const raw = readJsonRaw<SessionMeta>(p.meta);
    if (!raw || raw.id !== id || !["host", "container"].includes(raw.runtime) || typeof raw.pinned !== "boolean" || typeof raw.archived !== "boolean")
      return null;
    const meta = sanitize(raw, id, this.profileDir);
    if (!meta || meta.createdAt !== raw.createdAt || meta.updatedAt !== raw.updatedAt || meta.lastUsedAt !== raw.lastUsedAt) return null;
    return meta;
  }

  /** Writes are confined to real folders inside the profile (imported profiles may contain symlinks). */
  save(meta: SessionMeta): SessionMeta {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(meta.id)) throw new Error("Invalid session id");
    const sessions = join(this.profileDir, "sessions");
    if (!existsSync(sessions)) mkdirSync(sessions);
    assertContainedDir(sessions, this.profileDir);
    const p = sessionPaths(this.profileDir, meta.id);
    if (!existsSync(p.dir)) mkdirSync(p.dir);
    assertContainedDir(p.dir, this.profileDir);
    for (const d of [p.pi, p.workspace, p.state, p.policyDir]) if (existsSync(d)) assertContainedDir(d, this.profileDir);
    ensureSessionDirs(p);
    if (lstatSync(p.meta, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("session.json must not be a symlink");
    writeJson(
      p.meta,
      meta.modelAccess || meta.modelPrimary
        ? { ...meta, modelsApproval: approveModels(this.profileDir, meta.id, { primary: meta.modelPrimary, access: meta.modelAccess }) }
        : meta,
    );
    return meta;
  }
}

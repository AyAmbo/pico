import type { AccessMode, BridgePolicyFile, Decision, Grant, Policy, PolicyOverride } from "./types";
export type { Grant };

/** These variables belong to pico's launch protocol, even in imported profiles. */
export function isUserEnvName(key: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !key.startsWith("PICO_") && key !== "PI_CODING_AGENT_DIR" && key !== "PI_SKIP_VERSION_CHECK";
}

export const BUILTIN_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"] as const;
/** Tools pi ships but leaves inactive unless enabled */
export const OPTIONAL_BUILTIN_TOOLS = ["codemode", "tool_search"] as const;
export const DEFAULT_ACTIVE_TOOLS = ["read", "bash", "edit", "write"] as const;

export function defaultPolicy(): Policy {
  return {
    tools: {
      "*": "allow",
      read: "allow",
      bash: "allow",
      edit: "allow",
      write: "allow",
      grep: "deny",
      find: "deny",
      ls: "deny",
      codemode: "deny",
      tool_search: "deny",
    },
    extensions: {},
    skills: {},
    prompts: {},
    grants: [],
    workspaceMode: "rw",
    contextFiles: true,
  };
}

/** Resolve the decision for a tool name. */
// ---------------------------------------------------------------- validation of stored policy
// policy.json and session.json live in profile folders, which may be imported: accept well-typed
// values only (anything else is dropped, never trusted or allowed to throw later).

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isMode = (v: unknown): v is AccessMode => v === "ro" || v === "rw";
const isDecision = (v: unknown): v is Decision => v === "allow" || v === "ask" || v === "deny";
const optStr = (v: unknown) => (typeof v === "string" ? v : undefined);

/** The bridge consumes a complete, generated policy. An invalid document must not grant defaults. */
export function isBridgePolicy(value: unknown): value is BridgePolicyFile {
  return (
    isObj(value) &&
    value.version === 1 &&
    typeof value.updatedAt === "string" &&
    isObj(value.tools) &&
    isDecision(value.tools["*"]) &&
    Object.values(value.tools).every(isDecision) &&
    Array.isArray(value.paths) &&
    value.paths.every((rule) => isObj(rule) && typeof rule.path === "string" && isMode(rule.mode)) &&
    Array.isArray(value.denyPaths) &&
    value.denyPaths.every((path) => typeof path === "string") &&
    Array.isArray(value.disabledSkills) &&
    value.disabledSkills.every((name) => typeof name === "string")
  );
}

function mapOf<T>(v: unknown, ok: (x: unknown) => x is T): Record<string, T> {
  const out: Record<string, T> = {};
  if (isObj(v)) for (const [k, x] of Object.entries(v)) if (ok(x)) out[k] = x;
  return out;
}
const isBool = (x: unknown): x is boolean => typeof x === "boolean";

export function sanitizeGrants(v: unknown): Grant[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((g): Grant[] => {
    if (!isObj(g) || typeof g.id !== "string" || typeof g.hostPath !== "string" || typeof g.name !== "string" || !isMode(g.mode)) return [];
    return [
      {
        id: g.id,
        hostPath: g.hostPath,
        mode: g.mode,
        name: g.name,
        addedAt: optStr(g.addedAt) ?? "",
        approval: optStr(g.approval),
        scope: optStr(g.scope),
        canonical: optStr(g.canonical),
      },
    ];
  });
}

export function sanitizePolicy(v: unknown): Policy {
  const d = defaultPolicy();
  if (!isObj(v)) return d;
  return {
    tools: { ...d.tools, ...mapOf(v.tools, isDecision) },
    extensions: mapOf(v.extensions, isBool),
    mcp: mapOf(v.mcp, isBool),
    skills: mapOf(v.skills, isBool),
    prompts: mapOf(v.prompts, isBool),
    grants: sanitizeGrants(v.grants),
    workspaceMode: isMode(v.workspaceMode) ? v.workspaceMode : d.workspaceMode,
    contextFiles: typeof v.contextFiles === "boolean" ? v.contextFiles : d.contextFiles,
  };
}

export function sanitizeOverride(v: unknown): PolicyOverride {
  if (!isObj(v)) return {};
  const o: PolicyOverride = {};
  if (isObj(v.tools)) o.tools = mapOf(v.tools, isDecision);
  if (isObj(v.extensions)) o.extensions = mapOf(v.extensions, isBool);
  if (isObj(v.mcp)) o.mcp = mapOf(v.mcp, isBool);
  if (isObj(v.skills)) o.skills = mapOf(v.skills, isBool);
  if (isObj(v.prompts)) o.prompts = mapOf(v.prompts, isBool);
  if (Array.isArray(v.grantsAdded)) o.grantsAdded = sanitizeGrants(v.grantsAdded);
  if (Array.isArray(v.grantsRemoved)) o.grantsRemoved = v.grantsRemoved.filter((x): x is string => typeof x === "string");
  if (isObj(v.grantModes)) {
    o.grantModes = {};
    for (const [id, m] of Object.entries(v.grantModes))
      if (isObj(m) && isMode(m.mode) && typeof m.approval === "string" && typeof m.scope === "string" && typeof m.canonical === "string")
        o.grantModes[id] = { mode: m.mode, approval: m.approval, scope: m.scope, canonical: m.canonical };
  }
  if (isMode(v.workspaceMode)) o.workspaceMode = v.workspaceMode;
  if (typeof v.contextFiles === "boolean") o.contextFiles = v.contextFiles;
  return o;
}

export const MCP_RESOURCES = ["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"];
export function isMcpTool(name: string) {
  return name.startsWith("mcp__") || MCP_RESOURCES.includes(name);
}
export function toolDecision(policy: Pick<Policy, "tools">, toolName: string): Decision {
  const decision = policy.tools[toolName];
  if (isMcpTool(toolName) && !isDecision(decision)) return policy.tools["mcp__*"] ?? (policy.tools["*"] === "deny" ? "deny" : "ask");
  return isDecision(decision) ? decision : (policy.tools["*"] ?? "allow");
}

/** Extensions/skills/prompts default to enabled unless explicitly turned off. */
export function isEnabled(map: Record<string, boolean>, id: string): boolean {
  return map[id] ?? true;
}

function mergeRecord<T>(base: Record<string, T>, over?: Record<string, T>): Record<string, T> {
  return over ? { ...base, ...over } : { ...base };
}

/** effective = defaults + session override */
export function mergePolicy(defaults: Policy, override: PolicyOverride | null | undefined): Policy {
  if (!override) return clonePolicy(defaults);
  const removed = new Set(override.grantsRemoved ?? []);
  const modes = override.grantModes ?? {};
  const grants: Grant[] = defaults.grants
    .filter((g) => !removed.has(g.id))
    .map((g) => {
      const m = modes[g.id];
      return m ? { ...g, mode: m.mode, approval: m.approval, scope: m.scope, canonical: m.canonical } : { ...g };
    });
  for (const g of override.grantsAdded ?? []) {
    const idx = grants.findIndex((x) => x.id === g.id);
    if (idx >= 0) grants[idx] = { ...g };
    else grants.push({ ...g });
  }
  return {
    grants: uniqueGrantNames(grants),
    tools: mergeRecord(defaults.tools, override.tools),
    extensions: mergeRecord(defaults.extensions, override.extensions),
    mcp: mergeRecord(defaults.mcp ?? {}, override.mcp),
    skills: mergeRecord(defaults.skills, override.skills),
    prompts: mergeRecord(defaults.prompts, override.prompts),
    workspaceMode: override.workspaceMode ?? defaults.workspaceMode,
    contextFiles: override.contextFiles ?? defaults.contextFiles,
  };
}

/** Mount names (/grants/<name>) must be unique; later duplicates get a numeric suffix. */
export function uniqueGrantNames(grants: Grant[]): Grant[] {
  const used = new Set<string>();
  return grants.map((g) => {
    let name = g.name;
    for (let i = 2; used.has(name); i++) name = `${g.name}-${i}`;
    used.add(name);
    return name === g.name ? g : { ...g, name };
  });
}

export function clonePolicy(p: Policy): Policy {
  return {
    tools: { ...p.tools },
    extensions: { ...p.extensions },
    mcp: { ...p.mcp },
    skills: { ...p.skills },
    prompts: { ...p.prompts },
    grants: p.grants.map((g) => ({ ...g })),
    workspaceMode: p.workspaceMode,
    contextFiles: p.contextFiles,
  };
}

export type PermissionEdit =
  | { key: "tools" | "mcp" | "skills" | "extensions" | "prompts"; name: string; value: Decision | boolean | null }
  | { key: "contextFiles"; value: boolean | null }
  | { key: "workspaceMode"; value: AccessMode }
  | { key: "restoreGrant"; name: string };

// Each edit targets a single control. Merge it with the latest saved policy,
// including any changes whose worker is still restarting.
export function permissionPatch(current: PolicyOverride, edit: PermissionEdit): PolicyOverride {
  if (edit.key === "contextFiles" && (edit.value === null || isBool(edit.value))) return { contextFiles: edit.value ?? undefined };
  if (edit.key === "workspaceMode" && isMode(edit.value)) return { workspaceMode: edit.value };
  if ("name" in edit && typeof edit.name === "string" && edit.name && !Object.hasOwn(Object.prototype, edit.name)) {
    const { key, name } = edit;
    if (key === "restoreGrant") return { grantsRemoved: current.grantsRemoved?.filter((id) => id !== name) };
    const value = edit.value;
    if (["tools", "mcp", "extensions", "skills", "prompts"].includes(key) && (value === null || (key === "tools" ? isDecision(value) : isBool(value)))) {
      const map: Record<string, Decision | boolean> = { ...current[key] };
      if (value === null) delete map[name];
      else map[name] = value;
      return { [key]: map };
    }
  }
  throw Error("Invalid permission change.");
}

/** Remove override keys that equal the default (keeps overrides sparse). */
export function normalizeOverride(defaults: Policy, o: PolicyOverride): PolicyOverride {
  const out: PolicyOverride = {};
  const sparse = <T>(base: Record<string, T>, over?: Record<string, T>, fallback?: (k: string) => T) => {
    if (!over) return undefined;
    const r: Record<string, T> = {};
    for (const [k, v] of Object.entries(over)) {
      const baseValue = k in base ? base[k] : fallback?.(k);
      if (baseValue !== v) r[k] = v;
    }
    return Object.keys(r).length ? r : undefined;
  };
  // A tool's baseline is the profile value for that tool, else the fallback in effect for the
  // session (the session's own "*" override when present).
  const fallback = o.tools?.["*"] ?? toolDecision(defaults, "*");
  const toolsBase: Record<string, Decision> = { ...defaults.tools, "*": fallback };
  const mcpBaseline = toolDecision({ tools: toolsBase }, "mcp__*");
  if (o.tools?.["mcp__*"]) toolsBase["mcp__*"] = o.tools["mcp__*"];
  const tools = (() => {
    if (!o.tools) return undefined;
    const r: Record<string, Decision> = {};
    for (const [k, v] of Object.entries(o.tools)) {
      const base = k === "*" ? toolDecision(defaults, k) : k === "mcp__*" ? mcpBaseline : toolDecision({ tools: toolsBase }, k);
      if (base !== v) r[k] = v;
    }
    return Object.keys(r).length ? r : undefined;
  })();
  if (tools) out.tools = tools;
  // Resources disabled inside pi itself have an unknown default here, so explicit values are kept.
  const ext = sparse(defaults.extensions, o.extensions);
  if (ext) out.extensions = ext;
  const mcp = sparse(defaults.mcp ?? {}, o.mcp);
  if (mcp) out.mcp = mcp;
  const skills = sparse(defaults.skills, o.skills);
  if (skills) out.skills = skills;
  const prompts = sparse(defaults.prompts, o.prompts);
  if (prompts) out.prompts = prompts;
  if (o.grantsAdded?.length) out.grantsAdded = o.grantsAdded;
  const defaultIds = new Set(defaults.grants.map((g) => g.id));
  const removed = (o.grantsRemoved ?? []).filter((id) => defaultIds.has(id));
  if (removed.length) out.grantsRemoved = removed;
  const modes = Object.fromEntries(Object.entries(o.grantModes ?? {}).filter(([id]) => defaultIds.has(id)));
  if (Object.keys(modes).length) out.grantModes = modes;
  if (o.workspaceMode && o.workspaceMode !== defaults.workspaceMode) out.workspaceMode = o.workspaceMode;
  if (o.contextFiles !== undefined && o.contextFiles !== defaults.contextFiles) out.contextFiles = o.contextFiles;
  return out;
}

// ---------------------------------------------------------------- path rules

/** Normalize a POSIX path: collapse //, resolve . and .., strip trailing slash. */
export function normalizePosix(p: string): string {
  const abs = p.startsWith("/");
  const parts: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return (abs ? "/" : "") + parts.join("/") || (abs ? "/" : ".");
}

export function resolvePosix(cwd: string, p: string): string {
  if (p.startsWith("~")) return normalizePosix(p); // never resolve home; treated as literal → denied unless a rule matches
  return normalizePosix(p.startsWith("/") ? p : `${cwd}/${p}`);
}

export function isWithin(child: string, parent: string): boolean {
  if (parent === "/") return true;
  return child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);
}

export type PathAccess = "none" | AccessMode;

/** Most specific matching rule wins. */
export function pathAccess(rules: BridgePolicyFile["paths"], denyPaths: string[], absPath: string): PathAccess {
  const p = normalizePosix(absPath);
  for (const d of denyPaths) if (isWithin(p, normalizePosix(d))) return "none";
  let best: { len: number; mode: AccessMode } | null = null;
  for (const r of rules) {
    const rp = normalizePosix(r.path);
    if (isWithin(p, rp) && (!best || rp.length > best.len)) best = { len: rp.length, mode: r.mode };
  }
  return best ? best.mode : "none";
}

export const READ_TOOLS = new Set(["read", "grep", "find", "ls"]);
export const WRITE_TOOLS = new Set(["write", "edit"]);

/** Extract the path argument(s) a built-in tool will touch. */
export function toolPaths(toolName: string, input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (v: unknown) => {
    if (typeof v === "string" && v.length) out.push(v);
  };
  if (READ_TOOLS.has(toolName) || WRITE_TOOLS.has(toolName)) {
    add(input.path);
    add(input.file_path);
    if ((toolName === "grep" || toolName === "find" || toolName === "ls") && out.length === 0) out.push(".");
  }
  return out;
}

export interface ToolCheck {
  decision: Decision;
  reason?: string;
}

export interface ToolPathResolver {
  resolve(cwd: string, raw: string): string | null;
  canonical(path: string): string | null;
}

/** Full evaluation of a tool call against the bridge policy (pure; used by the bridge and tests). */
export function evaluateToolCall(
  policy: BridgePolicyFile,
  cwd: string,
  toolName: string,
  input: Record<string, unknown>,
  resolver?: ToolPathResolver,
): ToolCheck {
  const base = toolDecision(policy, toolName);
  if (base === "deny") return { decision: "deny", reason: `Tool "${toolName}" is denied by pico permissions.` };
  const paths = toolPaths(toolName, input);
  for (const raw of paths) {
    const abs = resolver ? resolver.resolve(cwd, raw) : resolvePosix(cwd, raw);
    if (!abs) return { decision: "deny", reason: "Could not resolve the tool path in pico." };
    // The only exception inside the protected policy mount is an exact,
    // host-published guide page. Check its canonical path before allowing it.
    if (toolName === "read" && policy.pico?.guidePages?.includes(abs) && (!resolver || resolver.canonical(abs) === abs)) continue;
    const access = pathAccess(policy.paths, policy.denyPaths, abs);
    const target = access !== "none" && resolver ? resolver.canonical(abs) : abs;
    const targetAccess = target ? pathAccess(policy.paths, policy.denyPaths, target) : "none";
    if (access === "none" || targetAccess === "none") return { decision: "deny", reason: `No access to ${abs} (not granted in pico).` };
    if (WRITE_TOOLS.has(toolName) && (access === "ro" || targetAccess === "ro")) return { decision: "deny", reason: `${abs} is read-only in pico.` };
  }
  if (toolName === "bash" && typeof input.command === "string") {
    for (const d of policy.denyPaths) {
      if (input.command.includes(d)) return { decision: "deny", reason: `Command references a protected path (${d}).` };
    }
  }
  return { decision: base };
}

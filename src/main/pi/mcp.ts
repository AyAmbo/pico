import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import {
  applies,
  defaultServer,
  exposures,
  mcpDestination,
  namespace,
  toolNamespace,
  validServerName,
  type McpChange,
  type McpDraft,
  type McpServer,
} from "@shared/mcp";
import type { Policy, SessionMeta } from "@shared/types";
import type { ProfileResources } from "./resources";
import { readCompleteFile } from "../core/safe-fs";
import { writeJson } from "../core/json-store";

export type McpEntry = McpDraft & { id: string; revision: number; values: Record<string, string> };
export type McpSelection = { entries: McpEntry[]; inactive: string[]; invalid?: boolean };
const MAX_FILE = 2 * 1024 * 1024;
const text = (value: unknown, max = 4096): value is string => typeof value === "string" && !value.includes("\0") && value.length <= max;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function parseDraft(d: McpDraft): McpDraft {
  if (!validServerName(d?.name)) throw Error("Use a short server name with letters, numbers, single hyphens or underscores.");
  const { name, kind, enabled, timeout, exposure } = d;
  if (!["session", "managed", "http"].includes(kind) || typeof enabled !== "boolean" || !exposures.includes(exposure))
    throw Error("Choose a connection and discovery mode.");
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 3600) throw Error("Use a timeout from 1 to 3600 seconds.");
  const base = { ...defaultServer(), name, kind, enabled, timeout, exposure };
  if (kind === "http") {
    if (!text(d.url) || !URL.canParse(d.url)) throw Error("Enter a Streamable HTTP URL.");
    const u = new URL(d.url);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || u.hash || u.search)
      throw Error("Use HTTP or HTTPS and put credentials in headers. Remove query parameters and fragments.");
    return { ...base, url: d.url };
  }
  if (!text(d.command, 1024) || !d.command.trim() || /[\r\n]/.test(d.command)) throw Error("Enter an executable and list arguments separately.");
  if (!Array.isArray(d.args) || d.args.length > 256 || d.args.some((x) => !text(x, 32768))) throw Error("Provide a list of command arguments.");
  if (!text(d.cwd) || (d.cwd && !d.cwd.startsWith("/"))) throw Error("Use an absolute container working directory.");
  if (d.templateId !== undefined && (!text(d.templateId, 100) || !/^[a-zA-Z0-9_-]+$/.test(d.templateId))) throw Error("Invalid template.");
  return { ...base, command: d.command, args: d.args, cwd: d.cwd, templateId: d.templateId };
}
function credentials(d: McpDraft, values: unknown, previous?: McpEntry, removeKeys: string[] = []) {
  if (!record(values) || Object.keys(values).length > 128) throw Error("Invalid MCP credentials.");
  if (!Array.isArray(removeKeys) || (previous && Object.keys(previous.values).some((key) => !Object.hasOwn(values, key) && !removeKeys.includes(key))))
    throw Error("Remove each unwanted credential explicitly before saving.");
  const changed = previous && mcpDestination(previous) !== mcpDestination(d);
  if (changed && Object.values(values).includes(null)) throw Error("Enter the credentials again or remove them before changing the destination or command.");
  const result: Record<string, string> = Object.create(null);
  const names = new Set<string>();
  for (const [key, v] of Object.entries(values)) {
    const header = d.kind === "http";
    const k = header ? key.toLowerCase() : key;
    if (names.has(k) || Object.hasOwn(Object.prototype, key) || key.length > 120 || !(header ? /^[a-zA-Z0-9_-]+$/ : /^[a-zA-Z_][a-zA-Z0-9_]*$/).test(key))
      throw Error("Use unique, valid header or environment variable names.");
    names.add(k);
    const value = v === null ? previous?.values[key] : v;
    if (!text(value, 16384) || !value || (header && /[\r\n]/.test(value))) throw Error("Enter a value for each credential or remove the empty row.");
    result[key] = value;
  }
  return result;
}
function validate(entries: McpEntry[]) {
  if (entries.length > 100) throw Error("This profile can store up to 100 MCP servers.");
  const names = new Set(entries.map((e) => namespace(e.name)));
  if (names.size !== entries.length || new Set(entries.map((e) => e.id)).size !== entries.length)
    throw Error("Choose unique MCP names. Pi treats hyphens and underscores alike.");
  if (Buffer.byteLength(JSON.stringify(entries, null, 2)) + 1 > MAX_FILE) throw Error("The MCP library is too large.");
  return entries;
}
function imported(json: string): McpEntry[] {
  if (!text(json, MAX_FILE)) throw Error("Choose a smaller MCP file.");
  let doc;
  try {
    doc = JSON.parse(json);
  } catch {
    throw Error("Invalid MCP JSON.");
  }
  if (!record(doc?.mcpServers) || !Object.keys(doc.mcpServers).length) throw Error("Expected an mcpServers object.");
  return Object.entries(doc.mcpServers).map(([name, v]) => {
    if (
      !record(v) ||
      !!v.url === !!v.command ||
      v.type === "sse" ||
      Object.keys(v).some((k) => !["type", "url", "command", "args", "env", "cwd", "headers", "enabled", "exposure", "timeout", "pico"].includes(k))
    )
      throw Error("Import only stdio or Streamable HTTP definitions. Keep advanced pi options in the session’s mcp.json.");
    const extra = record(v.pico) ? v.pico : {};
    const draft = parseDraft({
      ...defaultServer(),
      ...v,
      name,
      kind: v.url ? "http" : extra.managed === true ? "managed" : "session",
      templateId: extra.templateId as string | undefined,
      enabled: false,
    });
    return { ...draft, id: randomUUID(), revision: 1, values: credentials(draft, (v.url ? v.headers : v.env) ?? {}) };
  });
}
export class McpLibrary {
  private file: string;
  constructor(profile: string) {
    this.file = join(profile, "pico-mcp.json");
  }
  private read(): McpEntry[] {
    if (!lstatSync(this.file, { throwIfNoEntry: false })) return [];
    try {
      const entries: McpEntry[] = JSON.parse(readCompleteFile(this.file, MAX_FILE).toString("utf8"));
      return validate(
        entries.map((e) => {
          if (!text(e.id, 64) || !/^[0-9a-f-]{36}$/.test(e.id) || !Number.isSafeInteger(e.revision)) throw Error();
          const draft = parseDraft(e);
          return { ...draft, id: e.id, revision: e.revision, values: credentials(draft, e.values) };
        }),
      );
    } catch {
      throw Error("Cannot read pico-mcp.json. Restore the profile’s MCP settings from a backup.");
    }
  }
  list(): McpServer[] {
    return this.read().map(({ values, ...server }) => ({ ...server, keys: Object.keys(values) }));
  }
  selected(policy: Policy, templateId?: string, builtinEnabled = true): McpSelection {
    const selection: McpSelection = { entries: [], inactive: [] };
    if (!(policy.extensions["builtin:mcp"] ?? builtinEnabled)) return selection;
    try {
      for (const entry of this.read()) {
        if (applies(entry, policy.mcp, templateId)) selection.entries.push(entry);
        else selection.inactive.push(namespace(entry.name));
      }
    } catch {
      // A damaged settings file should disable MCP, never strand a chat.
      selection.invalid = true;
    }
    return selection;
  }
  change(action: McpChange) {
    const entries = this.read();
    const ref = action.type === "save" ? action.edit : action.type === "remove" ? action : undefined;
    const previous = ref ? entries.find((s) => s.id === ref.id) : undefined;
    if (ref && (!previous || ref.revision !== previous.revision)) throw Error("MCP settings changed. Reopen this server and try again.");
    const next = entries.filter((s) => s !== previous);
    if (action.type === "save") {
      const draft = parseDraft(action.draft);
      const values = credentials(draft, action.values, previous, action.edit?.removeKeys);
      next.push({ ...draft, id: previous?.id ?? randomUUID(), revision: (previous?.revision ?? 0) + 1, values });
    } else if (action.type === "import") next.push(...imported(action.json));
    else if (action.type !== "remove" || !previous) throw Error("Invalid MCP action.");
    writeJson(this.file, validate(next), 0o600);
    return this.list();
  }
  export(id: string) {
    const server = this.list().find((s) => s.id === id);
    if (!server) throw Error("Server no longer exists.");
    const { name, kind, command, args, cwd, url, exposure, timeout, templateId } = server;
    const config =
      kind === "http"
        ? { url }
        : { command, args, cwd: cwd || undefined, ...(kind === "managed" || templateId ? { pico: { managed: kind === "managed", templateId } } : {}) };
    return { mcpServers: { [name]: { ...config, exposure, timeout, enabled: false } } };
  }
}
// Shared by launch, policy reconciliation and cross-session consent. The
// fingerprint contains no commands, private values or template details.
export function selectedMcp(profileDir: string, meta: SessionMeta, policy: Policy, resources: ProfileResources) {
  if (meta.runtime !== "container") return;
  const enabled = resources.extensions.some((e) => e.id === "builtin:mcp" && e.enabledInPi);
  return new McpLibrary(profileDir).selected(policy, meta.template?.id, enabled);
}
export const mcpKey = (selection?: McpSelection) => JSON.stringify([selection?.invalid, selection?.entries.map((s) => [s.id, s.revision]).sort() ?? []]);

// Pi treats a leading ! as a command and $ as interpolation. Only escape at
// the pi config boundary. Managed helpers already receive literal strings.
function literalValues(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.replace(/\$|^!/g, (c) => "$" + c)]));
}
// Only a selected session receives these values, on its private stdin. Managed
// credentials go to the server's own container, never to the session process.
export function runtimeServers(entries: McpEntry[]) {
  return entries.map(({ id, name, kind, exposure, timeout, url, values, command, args, cwd }) => ({
    name,
    config: {
      exposure,
      timeout,
      ...(kind === "http"
        ? { url, headers: literalValues(values) }
        : kind === "managed"
          ? { command: "/usr/local/bin/node", args: ["/pico/bridge/mcp-client.mjs", "/pico/models/" + id + "/server.sock"] }
          : { command, args, cwd: cwd || undefined, env: literalValues(values) }),
    },
  }));
}

export function sanitizeStatus(data: import("@shared/mcp").McpStatus) {
  if (!Array.isArray(data?.servers) || !Array.isArray(data?.tools)) throw Error("MCP status unavailable.");
  const servers = data.servers.slice(0, 500).flatMap((s) => {
    if (!text(s?.name, 128) || !/^[\w-]+$/.test(s.name) || !text(s.state, 24) || !text(s.exposure, 24)) return [];
    return [{ name: s.name, state: s.state, exposure: s.exposure, count: Number.isSafeInteger(s.count) ? s.count : 0 }];
  });
  const tools = data.tools
    .filter((t) => text(t, 300) && /^(mcp__\w+|list_mcp_resources|list_mcp_resource_templates|read_mcp_resource)$/.test(t))
    .slice(0, 2000);
  const toolNamespaces: Record<string, string> = {};
  for (const tool of tools) {
    const owner = toolNamespace(tool, data.toolNamespaces?.[tool]);
    if (owner) toolNamespaces[tool] = owner;
  }
  return { servers, available: data.available === true, invalid: data.invalid === true, tools, toolNamespaces };
}

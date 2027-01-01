import { importedLibrary } from "./skill-library";
import { mcpNamespace, toolNamespace } from "@shared/mcp";
import { McpLibrary } from "./mcp";
import { mkdirSync, lstatSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { Inventory, InventoryCommand, InventoryExtension, InventoryPrompt, InventorySkill, InventoryTool } from "@shared/types";
import { readTextNoFollow } from "../core/safe-fs";
import { BUILTIN_TOOLS, OPTIONAL_BUILTIN_TOOLS, isMcpTool } from "@shared/policy";
import { readJson, writeJson } from "../core/json-store";
import { logger } from "../core/log";
import type { PathMap } from "../sessions/layout";
import { hostAgentPath, type Sandbox } from "./sandbox";

const log = logger("resources");

interface HelperResource {
  path: string;
  enabled: boolean;
  source: string;
  scope: string;
  origin: string;
  baseDir: string | null;
  packageName?: string | null;
  name?: string;
  description?: string;
}

interface HelperResolved {
  extensions: HelperResource[];
  skills: HelperResource[];
  prompts: HelperResource[];
  installFailures: { source: string; message: string }[];
}

export interface ResourceEntry {
  group?: string;
  id: string;
  label: string;
  path: string;
  source: string;
  packageName?: string;
  origin: "package" | "top-level" | "builtin";
  enabledInPi: boolean;
  baseDir: string | null;
  name?: string;
  description?: string;
}

export interface ProfileResources {
  extensions: ResourceEntry[];
  skills: ResourceEntry[];
  prompts: ResourceEntry[];
  installFailures: { source: string; message: string }[];
  scannedAt: string | null;
}

interface InventoryFile {
  tools: InventoryTool[];
  commands: InventoryCommand[];
  mcp?: { id: string; revision: number; namespace: string; tools: string[] }[];
  updatedAt: string | null;
}

export const CORE_EXTENSION_ID = "core";
const CORE_TOOLS = new Set<string>([...BUILTIN_TOOLS, "powershell"]);

export function extensionId(r: { path: string; source: string; baseDir: string | null }, agentDir: string): string {
  if (r.path.startsWith("builtin:")) return r.path;
  const base = r.baseDir ?? agentDir;
  return `${r.source}|${relative(base, r.path) || basename(r.path)}`;
}

export class ResourceService {
  private scans = new Map<string, Promise<ProfileResources>>();
  private cache = new Map<string, ProfileResources>();
  private imported = new Map<string, ReturnType<typeof importedLibrary>>();

  reloadSkills(profileDir: string) {
    try {
      this.imported.set(profileDir, importedLibrary(profileDir));
    } catch (e) {
      this.imported.set(profileDir, { skills: [], groups: [] });
      log.warn("Cannot load imported skills", e);
    }
  }

  constructor(private readonly sandbox: Sandbox) {}

  private file(profileDir: string, name: string): string {
    return join(profileDir, name);
  }

  get(profileDir: string): ProfileResources {
    let r = this.cache.get(profileDir);
    if (!r) {
      r = readJson<ProfileResources>(this.file(profileDir, "resources.json"), {
        extensions: [],
        skills: [],
        prompts: [],
        installFailures: [],
        scannedAt: null,
      });
      const lists = [r.extensions, r.skills, r.prompts];
      if (
        lists.some(
          (list) =>
            !Array.isArray(list) ||
            list.some(
              (item) => typeof item?.path !== "string" || (!item.path.startsWith("builtin:") && !item.path.startsWith(join(profileDir, "agent") + "/")),
            ),
        )
      ) {
        r = { extensions: [], skills: [], prompts: [], installFailures: [], scannedAt: null };
      }
      this.cache.set(profileDir, r);
    }
    if (!this.imported.has(profileDir)) this.reloadSkills(profileDir);
    const local = this.imported.get(profileDir)!.skills;
    return local.length ? { ...r, skills: [...r.skills, ...local] } : r;
  }

  /** Resolve extensions/skills/prompts with pi's own package manager (out of process). */
  forLaunch(profileDir: string) {
    return this.scans.get(profileDir) ?? (this.get(profileDir).scannedAt ? Promise.resolve(this.get(profileDir)) : this.refresh(profileDir));
  }
  refresh(profileDir: string) {
    const scan = this.scan(profileDir).finally(() => {
      if (this.scans.get(profileDir) === scan) this.scans.delete(profileDir);
    });
    this.scans.set(profileDir, scan);
    return scan;
  }
  private async scan(profileDir: string): Promise<ProfileResources> {
    this.reloadSkills(profileDir);
    const agentDir = join(profileDir, "agent");
    mkdirSync(agentDir, { recursive: true });
    let raw: HelperResolved;
    try {
      // Resolved in a network-less throwaway container: profile settings may name commands (npmCommand).
      raw = await this.sandbox.helper<HelperResolved>(profileDir, "resolve", (d) => ({ agentDir: d.agent, cwd: "/tmp" }));
    } catch (err) {
      log.warn("resolve failed", err);
      return this.get(profileDir);
    }
    // Only resources inside the profile are usable: paths are mapped back from the container and
    // anything outside the agent dir (e.g. a local package elsewhere on disk) is reported as unavailable.
    const failures = [...(raw.installFailures ?? [])];
    const mapList = (list: HelperResource[]) =>
      list.flatMap((r) => {
        const path = hostAgentPath(profileDir, r.path);
        if (!path) {
          failures.push({ source: r.source, message: `Outside the profile (${r.path}) — install it into the profile instead.` });
          return [];
        }
        return [{ ...r, path, baseDir: r.baseDir ? hostAgentPath(profileDir, r.baseDir) : null }];
      });
    const resolved: HelperResolved = {
      extensions: mapList(raw.extensions),
      skills: mapList(raw.skills),
      prompts: mapList(raw.prompts),
      installFailures: failures,
    };
    const extLabels = new Map<string, number>();
    for (const e of resolved.extensions) if (e.packageName) extLabels.set(e.packageName, (extLabels.get(e.packageName) ?? 0) + 1);
    const result: ProfileResources = {
      extensions: resolved.extensions.map((e) => {
        const builtin = e.path.startsWith("builtin:");
        const pkg = e.packageName ?? null;
        const label = builtin
          ? `${e.path.slice(8)} (built-in)`
          : pkg
            ? (extLabels.get(pkg) ?? 0) > 1
              ? `${pkg} › ${basename(e.path).replace(/\.(ts|js|mjs)$/, "")}`
              : pkg
            : basename(e.path).replace(/\/index\.(ts|js)$/, "");
        return {
          id: extensionId(e, agentDir),
          label,
          path: e.path,
          source: e.source,
          packageName: pkg ?? undefined,
          origin: builtin ? "builtin" : e.origin === "package" ? "package" : "top-level",
          enabledInPi: e.enabled,
          baseDir: e.baseDir,
        };
      }),
      skills: resolved.skills.map((s) => ({
        id: `${s.source}|${s.name}`,
        label: s.name ?? basename(s.path),
        name: s.name,
        description: s.description,
        path: s.path,
        source: s.source,
        origin: s.origin === "package" ? "package" : "top-level",
        enabledInPi: s.enabled,
        baseDir: s.baseDir,
      })),
      prompts: resolved.prompts.map((p) => ({
        id: `${p.source}|${p.name}`,
        label: p.name ?? basename(p.path),
        name: p.name,
        description: p.description,
        path: p.path,
        source: p.source,
        origin: p.origin === "package" ? "package" : "top-level",
        enabledInPi: p.enabled,
        baseDir: p.baseDir,
      })),
      installFailures: failures,
      scannedAt: new Date().toISOString(),
    };
    this.cache.set(profileDir, result);
    writeJson(this.file(profileDir, "resources.json"), result);
    return this.get(profileDir);
  }

  /** Attribute a pi sourceInfo to an extension id. */
  attribute(profileDir: string, sourceInfo: { path?: string; source?: string } | undefined, name: string, map: PathMap): string | null {
    const res = this.get(profileDir);
    const p = sourceInfo?.path ?? "";
    if (sourceInfo?.source === "builtin" || p.startsWith("builtin:")) {
      if (CORE_TOOLS.has(name) || p === `builtin:${name}`) return CORE_EXTENSION_ID;
      return p.startsWith("builtin:") ? p : CORE_EXTENSION_ID;
    }
    if (!p) return null;
    if (p.includes("pico-bridge")) return null;
    const host = map.toHost(p) ?? p;
    const exact = res.extensions.find((e) => e.path === host);
    if (exact) return exact.id;
    const owner = res.extensions
      .filter((e) => e.baseDir && (host === e.baseDir || host.startsWith(`${e.baseDir}/`)))
      .sort((a, b) => (b.baseDir?.length ?? 0) - (a.baseDir?.length ?? 0))[0];
    return owner?.id ?? null;
  }

  /** Merge a bridge inventory report into the profile's inventory cache. */
  recordReport(
    profileDir: string,
    report: {
      tools?: { name: string; description?: string; mcpNamespace?: string; sourceInfo?: { path?: string; source?: string } }[];
      commands?: { name: string; description?: string; source?: string; sourceInfo?: { path?: string; source?: string } }[];
    },
    loadedExtensionIds: string[],
    map: PathMap,
    profileServers: { id: string; name: string; revision: number }[] = [],
  ): void {
    const file = this.file(profileDir, "inventory.json");
    const inv = readJson<InventoryFile>(file, { tools: [], commands: [], updatedAt: null });
    const loaded = new Set([...loadedExtensionIds, CORE_EXTENSION_ID]);
    const tools: InventoryTool[] = [];
    for (const t of report.tools ?? []) {
      if (typeof t.name !== "string" || isMcpTool(t.name)) continue;
      const ext = this.attribute(profileDir, t.sourceInfo, t.name, map);
      if (!ext) continue;
      loaded.add(ext);
      tools.push({ name: t.name, description: t.description?.slice(0, 300), extensionId: ext });
    }
    const commands: InventoryCommand[] = [];
    for (const c of report.commands ?? []) {
      if (c.source !== "extension") continue;
      const ext = this.attribute(profileDir, c.sourceInfo, c.name, map);
      if (!ext) continue;
      commands.push({ name: c.name, description: c.description?.slice(0, 300), extensionId: ext });
    }
    // Only a server selected from the library can contribute names to its
    // profile defaults. Never retain descriptions, local servers or credentials.
    const shared = this.sharedReports(profileDir, inv);
    const discovered = profileServers.length ? mcpTools(report) : [];
    for (const { id, name, revision } of profileServers) {
      const previous = shared.get(id);
      if (previous && previous.revision !== revision) continue;
      const namespace = mcpNamespace(name);
      const names = discovered.filter((t) => t.mcpNamespace === namespace).map((t) => t.name);
      if (names.length) shared.set(id, { id, revision, namespace, tools: names });
      else shared.delete(id);
    }
    const next: InventoryFile = {
      mcp: [...shared.values()],
      tools: [...inv.tools.filter((t) => !isMcpTool(t.name) && !loaded.has(t.extensionId)), ...tools],
      commands: [...inv.commands.filter((c) => !loaded.has(c.extensionId)), ...commands],
      updatedAt: new Date().toISOString(),
    };
    writeJson(file, next);
  }

  private sharedReports(profileDir: string, inv: InventoryFile) {
    const valid = new Map<string, NonNullable<InventoryFile["mcp"]>[number]>();
    if (!Array.isArray(inv.mcp) || !inv.mcp.length) return valid;
    try {
      const library = new McpLibrary(profileDir).list();
      for (const row of inv.mcp) {
        const server = library.find((s) => s.id === row?.id && s.revision === row.revision);
        // Discard older profile caches that guessed ownership from a prefix.
        if (!server || row.namespace !== mcpNamespace(server.name) || !Array.isArray(row.tools)) continue;
        const tools = row.tools.filter((n) => typeof n === "string" && n.length <= 300 && /^\w+$/.test(n) && toolNamespace(n, row.namespace));
        valid.set(row.id, { id: row.id, revision: row.revision, namespace: row.namespace, tools });
      }
    } catch {
      /* Ignore unavailable MCP definitions, leaving other tools intact. */
    }
    return valid;
  }

  inventory(profileDir: string, sessionState?: string): Inventory {
    const res = this.get(profileDir);
    const inv = readJson<InventoryFile>(this.file(profileDir, "inventory.json"), { tools: [], commands: [], updatedAt: null });
    const mcp = sessionState
      ? sessionMcpTools(sessionState)
      : [...this.sharedReports(profileDir, inv).values()].flatMap((r) =>
          r.tools.map((name) => ({ name, mcpNamespace: r.namespace, extensionId: "builtin:mcp" })),
        );
    const coreTools: InventoryTool[] = [...BUILTIN_TOOLS, ...OPTIONAL_BUILTIN_TOOLS].map((name) => {
      const known = inv.tools.find((t) => t.name === name);
      return {
        name,
        description: known?.description,
        extensionId: name === "codemode" ? "builtin:codemode" : name === "tool_search" ? "builtin:tool-search" : CORE_EXTENSION_ID,
      };
    });
    const toolNames = new Set(coreTools.map((t) => t.name));
    if (process.platform !== "win32") toolNames.add("powershell"); // registered by pi but unusable on Linux
    const extensions: InventoryExtension[] = res.extensions.map((e) => ({
      id: e.id,
      label: e.label,
      path: e.path,
      source: e.source,
      origin: e.origin,
      enabledInPi: e.enabledInPi,
    }));
    const skills: InventorySkill[] = res.skills.map((s) => ({
      group: s.group,
      id: s.id,
      name: s.name ?? s.label,
      path: s.path,
      description: s.description,
      source: s.source,
      enabledInPi: s.enabledInPi,
    }));
    const prompts: InventoryPrompt[] = res.prompts.map((p) => ({
      id: p.id,
      name: p.name ?? p.label,
      path: p.path,
      source: p.source,
      enabledInPi: p.enabledInPi,
    }));
    return {
      extensions,
      tools: [...coreTools, ...inv.tools.filter((t) => !toolNames.has(t.name) && !isMcpTool(t.name)), ...mcp],
      commands: inv.commands,
      skillGroups: this.imported.get(profileDir)?.groups ?? [],
      skills,
      prompts,
      scannedAt: res.scannedAt ?? undefined,
    };
  }
}

function mcpTools(report: { tools?: { name: string; mcpNamespace?: string }[] }) {
  const tools = new Map<string, InventoryTool>();
  for (const t of report.tools ?? []) {
    if (typeof t?.name !== "string" || t.name.length > 300 || !isMcpTool(t.name) || !/^\w+$/.test(t.name)) continue;
    tools.set(t.name, { name: t.name, extensionId: "builtin:mcp", mcpNamespace: toolNamespace(t.name, t.mcpNamespace) });
    if (tools.size >= 2000) break;
  }
  return [...tools.values()];
}

// Keep offline permissions and launch-time tool exclusions local. Older
// versions also cached session tools in the profile, so ignore those on read.
function sessionMcpTools(state: string) {
  try {
    if (!lstatSync(state).isDirectory()) return [];
    return mcpTools(JSON.parse(readTextNoFollow(join(state, "inventory.json"), 4 * 1024 * 1024) ?? "{}"));
  } catch {
    return [];
  }
}

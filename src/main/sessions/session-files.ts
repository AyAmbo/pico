import { basename, dirname, join, relative, normalize } from "node:path";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import type { ResourceEntry, ProfileResources } from "../pi/resources";
import { assertContainedDir, isInside, readTextNoFollow } from "../core/safe-fs";
import { readJson } from "../core/json-store";
import type { Policy } from "@shared/types";
import type { SessionPaths } from "./layout";

export const agentView = (p: SessionPaths) => join(p.dir, ".agent-view");
export const modelChannel = (p: SessionPaths) => join(p.dir, ".model-channel");
export function sessionResources(resources: ProfileResources, policy: Policy) {
  const extensions = resources.extensions.filter((e) => policy.extensions[e.id] ?? e.enabledInPi);
  const owners = new Set(resources.extensions.filter((e) => e.origin === "package").map((e) => e.source));
  const active = new Set(extensions.map((e) => e.source));
  const allowed = (r: ResourceEntry) => !owners.has(r.source) || active.has(r.source);
  const skills = resources.skills.filter((e) => allowed(e) && (policy.skills[e.id] ?? e.enabledInPi));
  const prompts = resources.prompts.filter((e) => allowed(e) && (policy.prompts[e.id] ?? e.enabledInPi));
  return { extensions, skills, prompts };
}
export function resourceKey(resources: ProfileResources, policy: Policy) {
  const selected = sessionResources(resources, policy);
  return JSON.stringify([policy.contextFiles, ...Object.values(selected).map((group) => group.map((e) => e.id).sort())]);
}
export function subagentPackage(e: ResourceEntry) {
  return e.packageName === "pi-subagents" || /^npm:pi-subagents(?:@|$)/.test(e.source) || (e.origin === "package" && e.label === "pi-subagents");
}
function packageRoot(root: string, e: ResourceEntry) {
  const [type, a, b, c] = relative(root, e.path).split("/");
  if (type === "npm" && a === "node_modules" && b && (!b.startsWith("@") || c)) return join(root, type, a, b, b.startsWith("@") ? c! : "");
  if (type === "local-packages" && a) return join(root, type, a);
  if (type === "git" && a && b && c) return join(root, type, a, b, c);
  if (type === "extensions" && a) return join(root, type, a);
  return null;
}
function skillRoot(e: ResourceEntry) {
  return basename(e.path) === "SKILL.md" && basename(dirname(e.path)) === e.name ? dirname(e.path) : e.path;
}
const fileRoots = new Set(["extensions", "skills", "prompts", "pico-skills", "local-packages", "git", "npm"]);
const sensitive = /^(auth\.json|models(?:\.previous)?\.json|\.env(?:\..*)?|\.npmrc|\.git|credentials)$/;

// Build in a private staging directory. Never follow links, merge worker files back
// into the profile, or stage a whole shared node_modules directory.
export async function prepareSessionFiles(paths: SessionPaths, root: string, resources: ProfileResources, policy: Policy) {
  const selected = sessionResources(resources, policy);
  const view = agentView(paths);
  for (const dir of [view, modelChannel(paths)]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    assertContainedDir(dir, paths.dir);
  }
  const stage = await mkdtemp(join(paths.dir, ".prepare-"));
  const safe = (path: string) => {
    if (path === root || normalize(path) !== path || !isInside(path, root)) return false;
    const rel = relative(root, path);
    if (rel.split("/").some((part) => sensitive.test(part))) return false;
    return existsSync(path) && realpathSync(path) === join(realpathSync(root), rel);
  };
  const omitted = new Set<string>();
  const active = new Set(selected.extensions.map((e) => packageRoot(root, e)));
  for (const e of resources.extensions) {
    if (e.path.startsWith("builtin:") || selected.extensions.includes(e)) continue;
    const folder = packageRoot(root, e);
    if (folder && !active.has(folder)) omitted.add(folder);
    else omitted.add(e.path);
  }
  for (const s of resources.skills) if (!selected.skills.includes(s)) omitted.add(skillRoot(s));
  for (const p of resources.prompts) if (!selected.prompts.includes(p)) omitted.add(p.path);
  const copied = new Set<string>();
  const copy = async (path: string, config = false) => {
    if (copied.has(path) || !safe(path)) return;
    const rel = relative(root, path);
    if (!config) {
      const [top, part, pkg] = rel.split("/");
      if (!top || !fileRoots.has(top) || !part || (top === "npm" && (part !== "node_modules" || !pkg))) return;
      if (lstatSync(path).isDirectory() && (path === join(root, "npm/node_modules") || basename(path) === "node_modules")) return;
    }
    if (omitted.has(path)) throw Error("An enabled package depends on a disabled resource. Review the extension choices.");
    copied.add(path);
    const dest = join(stage, rel);
    await mkdir(dirname(dest), { recursive: true });
    await cp(path, dest, {
      recursive: true,
      filter: (file) => {
        if (sensitive.test(basename(file)) || omitted.has(file) || basename(file) === "node_modules") return false;
        const st = lstatSync(file);
        return st.isDirectory() || st.isFile();
      },
    });
    if (!lstatSync(path).isDirectory()) return;
    const raw = readTextNoFollow(join(path, "package.json"), 1024 * 1024);
    if (!raw) return;
    const manifest = JSON.parse(raw);
    for (const name of new Set(["dependencies", "optionalDependencies", "peerDependencies"].flatMap((k) => Object.keys(manifest[k] ?? {})))) {
      if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) continue;
      for (let parent = path; parent !== root && isInside(parent, root); parent = dirname(parent)) {
        const dep = join(parent, "node_modules", name);
        if (!existsSync(dep)) continue;
        await copy(dep);
        break;
      }
    }
  };
  try {
    for (const e of selected.extensions) {
      if (e.path.startsWith("builtin:")) continue;
      const folder = packageRoot(root, e);
      if (folder) await copy(folder);
    }
    for (const e of selected.skills) await copy(skillRoot(e));
    for (const e of selected.prompts) await copy(e.path);
    for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md", ...(policy.contextFiles ? ["AGENTS.md", "CLAUDE.md", "AGENTS.override.md"] : [])]) {
      const path = join(root, name);
      if (lstatSync(path, { throwIfNoEntry: false })?.isFile()) await copy(path, true);
    }
    const settings = readJson<Record<string, unknown>>(join(root, "settings.json"), {});
    const options = Object.fromEntries(
      [
        "defaultThinkingLevel",
        "compaction",
        "retry",
        "branchSummary",
        "hideThinkingBlock",
        "enableSkillCommands",
        "doubleEscapeAction",
        "images",
        "transport",
        "steeringMode",
        "followUpMode",
        "theme",
        "quietStartup",
        "collapseChangelog",
        "showImages",
        "editorPaddingX",
        "terminal",
        "thinkingBudgets",
      ]
        .filter((k) => Object.hasOwn(settings, k))
        .map((k) => [k, settings[k]]),
    );
    if (selected.extensions.some(subagentPackage)) {
      const cfg = settings.subagents as Record<string, unknown> | undefined;
      options.subagents = {
        ...cfg,
        defaultSubagentOnlyExtensions: [
          ...new Set([...(Array.isArray(cfg?.defaultSubagentOnlyExtensions) ? cfg.defaultSubagentOnlyExtensions : []), "/pico/bridge/child-provider.js"]),
        ],
      };
      await copy(join(root, "agents"), true);
    }
    await writeFile(join(stage, "settings.json"), JSON.stringify(options), { mode: 0o600 });
    // The bind root stays stable across pi restarts. Rename whole entries rather
    // than writing through paths a previous worker might have modified.
    const retired = await mkdtemp(join(paths.dir, ".retired-"));
    try {
      for (const entry of await readdir(view)) {
        const path = join(view, entry);
        // Pi owns these two files inside this session. Keep them in place,
        // never promote them to the shared profile or a host session.
        if (entry === "mcp.json" || entry === "mcp-auth.json") {
          const stat = lstatSync(path, { throwIfNoEntry: false });
          if (stat?.isFile() && stat.nlink === 1) continue;
        }
        await rename(path, join(retired, entry));
      }
      for (const entry of await readdir(stage)) await rename(join(stage, entry), join(view, entry));
    } finally {
      await rm(retired, { force: true, recursive: true });
    }
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}

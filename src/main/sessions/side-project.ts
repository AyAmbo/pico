import { chmod, mkdir, rm } from "node:fs/promises";
import { existsSync, fstatSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { evaluateToolCall, isBridgePolicy, toolDecision } from "@shared/policy";
import type { FileRoot } from "@shared/types";
import { FileService } from "../files/file-service";
import { assertContainedDir, copyDescriptorAtomic, isInside, readTextNoFollow } from "../core/safe-fs";
import type { SessionController } from "./controller";

const files = new FileService();
const omitted = new Set([".git", "node_modules", ".venv", "__pycache__", ".cache"]);
const readTools = ["read", "ls", "find", "grep"];
const writes = ["edit", "write", "bash"];

export function copyPath(c: SessionController, id: string) {
  if (!/^[a-f0-9]{12}$/.test(id)) throw Error("Invalid side chat ID.");
  return join(c.paths.dir, "side-" + id);
}

// The destination is a fresh, pico-owned directory outside the running
// container. Copy from verified descriptors so a link can't import host files.
export async function snapshotProject(src: string, dest: string, check: () => void) {
  const root: FileRoot = { id: "workspace", label: "Workspace", hostPath: src, agentPath: "/workspace", mode: "ro" };
  let count = 0,
    bytes = 0;
  const queue = [""];
  while (queue.length) {
    check();
    for (const node of await files.list(root, queue.pop()!)) {
      check();
      if (node.kind === "symlink" || omitted.has(node.name)) continue;
      bytes += node.size;
      if (++count > 30000 || bytes > 1024 ** 3) throw Error("Too large for a side copy (30,000 entries or 1 GiB). Use the shared workspace.");
      const path = join(dest, node.rel);
      if (!isInside(path, dest)) throw Error("Invalid copy path.");
      if (node.kind === "dir") {
        await mkdir(path, { mode: 0o700 });
        queue.push(node.rel);
        continue;
      }
      const source = await files.openForCopy(root, node.rel);
      try {
        await copyDescriptorAtomic(source.fd, path, true);
        if (fstatSync(source.fd).mode & 0o111) await chmod(path, 0o700);
      } finally {
        source.close();
      }
    }
  }
}

function policy(c: SessionController) {
  const p = JSON.parse(readTextNoFollow(c.paths.policyFile, 16 * 1024 * 1024) ?? "null");
  if (!isBridgePolicy(p)) throw Error("The session permissions are unavailable.");
  return p;
}
function string(v: unknown, limit = 64000) {
  if (typeof v !== "string" || v.length > limit || v.includes("\0")) throw Error("Missing or invalid tool argument.");
  return v;
}

export class SideProject {
  private seen = new Map<string, string>();
  constructor(
    private c: SessionController,
    private roots: () => FileRoot[],
    private work: boolean,
    private copy: string | undefined,
    private askChanges: boolean,
    private approve: (summary: string) => Promise<void>,
    private check: () => void,
  ) {}
  private locations() {
    const roots = this.roots();
    if (this.copy) {
      assertContainedDir(this.copy, this.c.paths.dir);
      return [{ ...roots[0]!, hostPath: this.copy }];
    }
    const plan = this.c.launchPlan();
    return roots.filter(
      (r) =>
        plan && (plan.runtime === "host" || plan.mounts.some((m) => m.agent === r.agentPath && m.host === r.hostPath && (r.mode !== "rw" || m.mode === "rw"))),
    );
  }
  async prepare() {
    const p = policy(this.c);
    if (!this.c.launchPlan()) throw Error("Start pi before opening project tools.");
    if (this.copy && !existsSync(this.copy)) {
      const read = toolDecision(p, "read");
      if (!this.work || read === "deny") throw Error("Workspace copies require Read access.");
      if (read === "ask") await this.approve("Read the workspace to make a private project copy");
      this.check();
      await mkdir(this.copy, { mode: 0o700 });
      try {
        await snapshotProject(this.roots()[0]!.hostPath, this.copy, () => {
          this.check();
          if (toolDecision(policy(this.c), "read") === "deny") throw Error("Read access revoked.");
        });
      } catch (err) {
        await rm(this.copy, { recursive: true, force: true });
        throw err;
      }
    }
    const roots = this.locations();
    const names = [...readTools, ...(this.work ? writes : [])].filter((name) => {
      if (toolDecision(p, name) === "deny") return false;
      if (name === "bash") return !this.copy && this.c.meta.runtime === "container";
      if (name === "edit" || name === "write") return roots.some((r) => r.mode === "rw" && !r.file);
      return true;
    });
    return { names, copy: !!this.copy, roots: roots.map((r) => ({ path: r.agentPath, writable: this.work && r.mode === "rw" && !r.file })) };
  }
  async run(name: string, args: Record<string, unknown>) {
    this.check();
    const change = writes.includes(name);
    if (!readTools.includes(name) && !(this.work && change)) throw Error("Tool unavailable in this side chat.");
    const shell = name === "bash";
    if (shell && (this.copy || this.c.meta.runtime !== "container")) throw Error("Commands require a shared container.");
    const cwd = this.roots()[0]!.agentPath;
    const path = shell ? "" : resolve(cwd, string(args.path ?? ".", 4000));
    const command = shell ? string(args.command, 8000) : "";
    const checkPermission = () => {
      this.check();
      const decision = evaluateToolCall(policy(this.c), cwd, name, shell ? { command } : { path });
      if (decision.decision === "deny") throw Error(decision.reason);
      return decision.decision;
    };
    const decision = checkPermission();
    if (decision === "ask" || (change && this.askChanges)) {
      const detail = shell
        ? command
        : path +
          (name === "write"
            ? "\n" + string(args.content)
            : name === "edit"
              ? "\n− " + string(args.oldText) + "\n+ " + string(args.newText)
              : args.query
                ? "\n" + string(args.query, 512)
                : "");
      await this.approve(name + " · " + detail);
    }
    if (checkPermission() === "ask" && decision !== "ask") throw Error("Project access changed. Retry.");
    if (shell) return { execute: true };
    const root = this.locations()
      .filter((r) => r.agentPath === path || (!r.file && isInside(path, r.agentPath)))
      .sort((a, b) => b.agentPath.length - a.agentPath.length)[0];
    if (!root) throw Error("Choose a path under a currently mounted project root.");
    const rel = relative(root.agentPath, path);
    const recheck = () => {
      const updated = checkPermission();
      if (
        (updated === "ask" && decision !== "ask") ||
        !this.locations().some((r) => r.hostPath === root.hostPath && r.mode === root.mode && r.agentPath === root.agentPath)
      )
        throw Error("Project access changed. Retry.");
    };
    try {
      if (name === "ls") return (await files.list(root, rel)).slice(0, 200).map((n) => n.name + (n.kind === "dir" ? "/" : ""));
      if (name === "grep" || name === "find") return await search(root, rel, name, string(args.query, 512), recheck);
      if (name === "read") {
        const file = await files.read(root, rel);
        if (file.binary || file.text == null || file.text.includes("\uFFFD")) throw Error("Binary file. Choose a text file.");
        const offset = Number.isSafeInteger(args.offset) ? Math.max(0, Number(args.offset)) : 0;
        if (!file.truncated && file.text.length <= 64000) this.seen.set(path, file.text);
        return {
          text: file.text.slice(offset, offset + 16000),
          more: offset + 16000 < file.text.length ? offset + 16000 : undefined,
          truncated: file.truncated,
        };
      }
      const previous = this.seen.get(path) ?? null;
      let content: string;
      if (name === "write") content = string(args.content);
      else {
        const from = string(args.oldText),
          to = string(args.newText);
        if (previous === null || !from || previous.indexOf(from) < 0 || previous.indexOf(from) !== previous.lastIndexOf(from))
          throw Error("Read the file first and match exactly one occurrence.");
        content = previous.replace(from, () => to);
      }
      await files.replaceText(root, rel, content, previous, recheck);
      this.seen.set(path, content);
      return "Saved " + path;
    } catch (err) {
      // Filesystem errors can contain private host paths.
      if ((err as NodeJS.ErrnoException).code) throw Error("Cannot access that project path. Check its name and permissions.");
      throw err;
    } finally {
      recheck();
    }
  }
}

async function search(root: FileRoot, rel: string, tool: string, query: string, check: () => void) {
  if (!query.trim()) throw Error("A search term is required.");
  const matches: string[] = [];
  const queue = [rel];
  let count = 0,
    bytes = 0;
  while (queue.length) {
    check();
    const dir = queue.shift()!;
    for (const node of await files.list(root, dir)) {
      if (omitted.has(node.name) || node.kind === "symlink") continue;
      if (++count > 3000 || bytes > 8 * 1024 * 1024 || matches.length >= 50) return { matches, truncated: true };
      if (node.kind === "dir") queue.push(node.rel);
      const label = join(root.agentPath, node.rel);
      if (tool === "find" && node.name.includes(query)) matches.push(label);
      if (tool !== "grep" || node.kind !== "file" || node.size > 512 * 1024) continue;
      bytes += node.size;
      const file = await files.read(root, node.rel).catch(() => null);
      if (!file?.text) continue;
      const lines = file.text.split("\n");
      for (let i = 0; i < lines.length && matches.length < 50; i++)
        if (lines[i]!.includes(query)) matches.push(label + ":" + (i + 1) + " " + lines[i]!.slice(0, 240));
    }
  }
  return { matches };
}

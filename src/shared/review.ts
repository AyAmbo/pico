import type { FileRoot } from "./types";
import type { RenderItem } from "./chat-model";

export interface FileTarget {
  root: FileRoot;
  rel: string;
  line: number;
  kind: "file" | "dir";
}

export const MAX_LINKS_PER_CHECK = 64;

export type DocumentPath = { root: FileRoot; rel: string };
export function validFilePath(path: string) {
  return !!path && path.length <= 4000 && !/[:\\*?\0\r\n]/.test(path) && !path.startsWith("//") && !path.split("/").includes("..");
}

/** Decode Markdown destinations exactly once. Prose and tool arguments
 * already contain filenames. A tool path can even end in a literal #L1. */
export function fileReference(value: string, kind: "url" | "prose" | "tool" = "url", source?: DocumentPath) {
  if (value.length > 4000) return;
  let path = value,
    line = 1;
  if (kind !== "tool") {
    const match = /^(.+?)(?::(\d+)(?::\d+|-\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(value.trim());
    if (!match) return;
    path = match[1]!;
    const n = Number(match[2] ?? match[3]);
    if (Number.isSafeInteger(n) && n > 0) line = n;
  }
  if (kind === "url") {
    try {
      path = decodeURIComponent(path);
    } catch {
      return;
    }
  }
  if (source && path && !path.startsWith("/")) {
    if (source.root.file) return;
    const parts = source.rel.split("/").slice(0, -1);
    for (const part of path.split("/")) {
      if (part === "..") {
        if (!parts.length) return;
        parts.pop();
      } else if (part && part !== ".") parts.push(part);
    }
    path = [source.root.agentPath, ...parts].join("/") + (path.endsWith("/") ? "/" : "");
  } else path = path.replace(/^\.\//, "");
  if (!validFilePath(path)) return;
  return { path, line };
}
export function resolveReference(roots: FileRoot[], path: string) {
  path = path.replace(/\/+$/, "");
  if (!path) return;
  if (!path.startsWith("/")) {
    const root = roots.find((x) => x.id === "workspace");
    if (root) return { root, rel: path };
    return;
  }
  for (const root of [...roots].sort((a, b) => b.agentPath.length - a.agentPath.length)) {
    if (path === root.agentPath) return { root, rel: "" };
    if (!root.file && path.startsWith(root.agentPath + "/")) return { root, rel: path.slice(root.agentPath.length + 1) };
  }
}
export function reportedEdits(items: RenderItem[]) {
  const edits = new Map<string, Set<string>>();
  let paths = new Set<string>(),
    last = "";
  function flush() {
    if (last && paths.size) edits.set(last, paths);
    last = "";
    paths = new Set();
  }
  for (const item of items) {
    if (item.kind === "user" || item.kind === "compaction" || item.kind === "branchSummary") flush();
    if (item.kind !== "assistant") continue;
    last = item.key;
    if (!Array.isArray(item.message.content)) continue;
    for (const call of item.message.content) {
      if (call.type !== "toolCall" || !(call.name === "edit" || call.name === "write")) continue;
      const result = item.toolResults[call.id],
        path = call.arguments?.path;
      if (result && !result.isError && typeof path === "string" && path) paths.add(path);
    }
  }
  flush();
  return edits;
}

/** Textareas expose LF only. Retain the actual separators in the unchanged
 * prefix and suffix, including when a line is inserted in a mixed file. */
export function editedText(previous: string, value: string) {
  if (!previous.includes("\r")) return value;
  const endings = previous.match(/\r\n?|\n/g)!;
  if (endings.every((e) => e === endings[0])) return value.replaceAll("\n", endings[0]!);
  const before = previous.split(/\r\n?|\n/);
  const after = value.split("\n");
  let suffix = 0;
  while (suffix < Math.min(before.length, after.length) - 1 && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;
  return after
    .map((line, i) => {
      if (i === after.length - 1) return line;
      const index = i >= after.length - 1 - suffix ? i + before.length - after.length : i;
      return line + (endings[index] ?? endings.at(-1));
    })
    .join("");
}

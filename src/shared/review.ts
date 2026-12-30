import type { FileRoot } from "./types";
import type { RenderItem } from "./chat-model";

export function fileReference(value: string) {
  const match = /^(.+?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(value.trim());
  if (!match) return;
  let path = match[1]!;
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  path = path.replace(/^\.\//, "");
  if (
    !path ||
    path.length > 4000 ||
    path.includes(":") ||
    path.includes("\\") ||
    /[\0\r\n]/.test(path) ||
    path.startsWith("//") ||
    path.split("/").includes("..")
  )
    return;
  return { path, line: Math.max(1, Number(match[2] ?? match[3]) || 1) };
}
export function resolveReference(roots: FileRoot[], path: string) {
  if (!path.startsWith("/")) {
    const root = roots.find((x) => x.id === "workspace");
    if (root) return { root, rel: path };
    return;
  }
  for (const root of [...roots].sort((a, b) => b.agentPath.length - a.agentPath.length)) {
    if (root.file ? path === root.agentPath : path.startsWith(root.agentPath + "/")) return { root, rel: path.slice(root.agentPath.length + 1) };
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

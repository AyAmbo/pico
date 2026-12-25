// Built-in pi slash commands and how pico's chat mode handles each one.
// Compare with docs/slash-commands.md in the bundled pi package.

export type BuiltinHandling =
  | "native" // implemented by pico directly
  | "terminal"; // opens the terminal view and runs the command in the real TUI

export interface BuiltinCommand {
  name: string;
  args?: string;
  description: string;
  handling: BuiltinHandling;
}

export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: "side", args: "[question]", description: "Ask privately beside the running session", handling: "native" },
  { name: "btw", args: "[question]", description: "Open a side chat", handling: "native" },
  { name: "model", args: "[provider/model]", description: "Select a model", handling: "native" },
  { name: "thinking", args: "[level]", description: "Set the thinking level", handling: "native" },
  { name: "scoped-models", description: "Configure models used for cycling", handling: "terminal" },
  { name: "settings", description: "Open settings", handling: "native" },
  { name: "login", args: "[provider]", description: "Add provider authentication", handling: "native" },
  { name: "logout", args: "[provider]", description: "Remove provider authentication", handling: "native" },
  { name: "new", description: "Start a new session", handling: "native" },
  { name: "resume", description: "Resume another session (search)", handling: "native" },
  { name: "name", args: "[name]", description: "Set the session display name", handling: "native" },
  { name: "session", description: "Show session information and statistics", handling: "native" },
  { name: "tree", description: "Navigate the session tree", handling: "native" },
  { name: "fork", description: "New session from an earlier user message", handling: "native" },
  { name: "clone", description: "Duplicate the session at its current position", handling: "native" },
  { name: "compact", args: "[instructions]", description: "Compact the context", handling: "native" },
  { name: "import", args: "<path>", description: "Import a JSONL session", handling: "native" },
  { name: "copy", description: "Copy the last assistant message", handling: "native" },
  { name: "export", args: "[html|jsonl]", description: "Export the session as HTML or JSONL", handling: "native" },
  { name: "share", description: "Upload the session and get a viewer link", handling: "terminal" },
  { name: "bug", args: "[description]", description: "Prepare a bug report for the pi developers", handling: "terminal" },
  { name: "trust", description: "Save a project trust decision", handling: "terminal" },
  { name: "reload", description: "Reload extensions, skills, templates and context files", handling: "native" },
  { name: "hotkeys", description: "Show keyboard shortcuts", handling: "native" },
  { name: "changelog", description: "Show the pi changelog", handling: "native" },
  { name: "quit", description: "Stop this session's agent", handling: "native" },
];

/** Extension commands that need the TUI because they rely on custom terminal components. */
export const TERMINAL_ONLY_EXTENSION_COMMANDS = new Set(["mcp", "llama"]);

/** Commands registered by pico-bridge — hidden from completion. */
export const BRIDGE_COMMAND_PREFIX = "pico-";

export interface ParsedSlash {
  name: string;
  args: string;
}

export function parseSlash(text: string): ParsedSlash | null {
  const m = /^\/([A-Za-z0-9:_.\-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1] as string, args: (m[2] ?? "").trim() };
}

export interface CompletionItem {
  name: string;
  args?: string;
  description?: string;
  source: "builtin" | "extension" | "prompt" | "skill";
  handling?: BuiltinHandling;
}

/** Fuzzy-ish ranking: prefix > word-boundary > substring. */
export function rankCompletions(items: CompletionItem[], query: string, limit = 12): CompletionItem[] {
  const q = query.toLowerCase();
  const scored: { item: CompletionItem; score: number }[] = [];
  for (const item of items) {
    const n = item.name.toLowerCase();
    let score = -1;
    if (!q) score = 1;
    else if (n.startsWith(q)) score = 100 - n.length;
    else if (n.split(/[:\-_.]/).some((w) => w.startsWith(q))) score = 60 - n.length;
    else if (n.includes(q)) score = 30 - n.length;
    else if ((item.description ?? "").toLowerCase().includes(q)) score = 5;
    if (score >= 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return scored.slice(0, limit).map((s) => s.item);
}

/** `!cmd` runs a bash command whose output enters context; `!!cmd` keeps it out of context. */
export function parseBang(text: string): { command: string; excludeFromContext: boolean } | null {
  const t = text.trimStart();
  if (t.startsWith("!!")) {
    const command = t.slice(2).trim();
    return command ? { command, excludeFromContext: true } : null;
  }
  if (t.startsWith("!")) {
    const command = t.slice(1).trim();
    return command ? { command, excludeFromContext: false } : null;
  }
  return null;
}

/** A provider qualifier always limits the search, even for partial model names. */
export function matchingModels<T extends { provider: string; id: string }>(models: T[], query: string): T[] {
  const name = query.trim();
  const slash = name.indexOf("/");
  const id = name.slice(slash + 1);
  if (!id || slash === 0) return [];
  const candidates = slash < 0 ? models : models.filter((model) => model.provider === name.slice(0, slash));
  const exact = candidates.filter((model) => model.id === id);
  return exact.length ? exact : candidates.filter((model) => model.id.includes(id));
}

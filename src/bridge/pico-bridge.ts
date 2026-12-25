// pico-bridge — a pi extension loaded into every pico session (chat and terminal).
//
// Responsibilities
//   * enforce pico permissions on every pi tool call (allow / ask / deny + path rules)
//   * report the tool/command inventory (what each extension provides)
//   * record per-answer metrics identically in RPC and TUI mode
//   * publish driver state (active transcript, leaf, busy) for pico's handoff logic
//   * provide hidden helper commands for the chat UI (/pico-tree, /pico-reload)
//
// Inputs:  PICO_POLICY_FILE (read-only JSON written by pico), PICO_STATE_DIR (writable)
// Outputs: $PICO_STATE_DIR/{inventory.json, metrics.jsonl, bridge.json, approvals.json}
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateToolCall, isBridgePolicy } from "../shared/policy";
import { toolPathResolver } from "./tool-paths";
import type { BridgePolicyFile, LiveState, TreeNavigation } from "../shared/types";

// Minimal structural types for the parts of pi's extension API used here.
interface SourceInfo {
  path?: string;
  source?: string;
  scope?: string;
  origin?: string;
  baseDir?: string;
}
interface Ctx {
  mode?: string;
  hasUI?: boolean;
  cwd: string;
  ui: {
    select(title: string, options: string[], opts?: { timeout?: number }): Promise<string | undefined>;
    notify(message: string, type?: "info" | "warning" | "error"): void;
    setEditorText?(text: string): void;
  };
  sessionManager: {
    getSessionFile(): string | undefined;
    getLeafId(): string | null;
    getEntry(id: string): { type: string; message?: { role: string; content?: unknown } } | undefined;
    getSessionId(): string;
  };
  getContextUsage?(): LiveState["contextUsage"];
  navigateTree?(targetId: string, options?: { summarize?: boolean }): Promise<{ cancelled: boolean }>;
  reload?(): Promise<void>;
  waitForIdle?(): Promise<void>;
}
interface Api {
  on(event: string, handler: (event: any, ctx: Ctx) => unknown): void;
  registerCommand(name: string, options: { description?: string; handler: (args: string, ctx: Ctx) => Promise<void> | void }): void;
  getAllTools(): { name: string; description?: string; sourceInfo?: SourceInfo }[];
  getCommands(): { name: string; description?: string; source?: string; sourceInfo?: SourceInfo }[];
}

const POLICY_FILE = process.env.PICO_POLICY_FILE ?? "";
const STATE_DIR = process.env.PICO_STATE_DIR ?? "";
export const APPROVAL_MARKER = "pico:approval ";

const BLOCKED_POLICY: BridgePolicyFile = {
  version: 1,
  tools: { "*": "deny" },
  paths: [],
  denyPaths: [],
  disabledSkills: [],
  updatedAt: "",
};

let cachedPolicy: { mtimeMs: number; policy: BridgePolicyFile } | null = null;

function loadPolicy(): BridgePolicyFile {
  if (!POLICY_FILE) return BLOCKED_POLICY;
  try {
    const st = statSync(POLICY_FILE);
    if (cachedPolicy && cachedPolicy.mtimeMs === st.mtimeMs) return cachedPolicy.policy;
    const policy: unknown = JSON.parse(readFileSync(POLICY_FILE, "utf8"));
    if (!isBridgePolicy(policy)) return BLOCKED_POLICY;
    cachedPolicy = { mtimeMs: st.mtimeMs, policy };
    return policy;
  } catch {
    // Fail closed when a policy file was configured but cannot be read.
    return BLOCKED_POLICY;
  }
}

function stateFile(name: string): string | null {
  if (!STATE_DIR) return null;
  if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true });
  return join(STATE_DIR, name);
}

function writeJsonAtomic(name: string, value: unknown): void {
  const file = stateFile(name);
  if (!file) return;
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value, null, 1));
    renameSync(tmp, file);
  } catch {
    /* state reporting is best effort */
  }
}

function appendJsonl(name: string, value: unknown): void {
  const file = stateFile(name);
  if (!file) return;
  try {
    appendFileSync(file, `${JSON.stringify(value)}\n`);
  } catch {
    /* best effort */
  }
}

function readJson<T>(name: string, fallback: T): T {
  const file = stateFile(name);
  if (!file || !existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function summarizeArgs(toolName: string, input: Record<string, unknown>): string {
  if (toolName === "bash" && typeof input.command === "string") return input.command;
  if (typeof input.path === "string") return input.path;
  const s = JSON.stringify(input);
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}

export default function picoBridge(pi: Api): void {
  let mode = "unknown";
  let busy = false;
  let aborted = false;
  let sessionFile: string | undefined;
  let leafId: string | null = null;
  let navigation: TreeNavigation | undefined;
  let leafWatch: NodeJS.Timeout | undefined;
  const sessionApprovals = new Set<string>(readJson<string[]>("approvals.json", []));

  const publishState = (ctx: Ctx, onlyIfMoved = false) => {
    try {
      const file = ctx.sessionManager.getSessionFile();
      const leaf = ctx.sessionManager.getLeafId();
      if (onlyIfMoved && file === sessionFile && leaf === leafId) return;
      sessionFile = file;
      leafId = leaf;
    } catch {
      return;
    }
    let contextUsage: LiveState["contextUsage"];
    try {
      contextUsage = ctx.getContextUsage?.();
    } catch {
      // The session may be shutting down. Still report its final position.
    }
    writeJsonAtomic("bridge.json", {
      pid: process.pid,
      driverId: process.env.PICO_DRIVER_ID,
      navigation,
      mode,
      sessionFile,
      leafId,
      busy,
      aborted,
      contextUsage,
      updatedAt: Date.now(),
    });
  };

  const publishInventory = () => {
    try {
      const tools = pi.getAllTools().map((t) => ({ name: t.name, description: t.description, sourceInfo: t.sourceInfo }));
      const commands = pi
        .getCommands()
        .filter((c) => !c.name.startsWith("pico-"))
        .map((c) => ({ name: c.name, description: c.description, source: c.source, sourceInfo: c.sourceInfo }));
      writeJsonAtomic("inventory.json", { tools, commands, updatedAt: Date.now() });
    } catch {
      /* inventory is best effort */
    }
  };

  if (process.env.PICO_CONTAINER === "1" && process.env.PICO_TOOLS_DIR === "/pico/tools") {
    pi.on("before_agent_start", (event: { systemPrompt: string }) => {
      const dirs = (process.env.PATH ?? "").split(":").filter((d) => d.startsWith("/"));
      const tools = [
        "python3",
        "pip",
        "convert",
        "identify",
        "magick",
        "file",
        "pdftoppm",
        "pdftotext",
        "tesseract",
        "ffmpeg",
        "ffprobe",
        "gcc",
        "cmake",
        "make",
        "gdb",
        "git",
        "rg",
        "node",
        "npm",
      ].filter((n) => dirs.some((d) => existsSync(join(d, n))));
      const libraries = ["numpy", "pandas", "matplotlib", "scipy"].filter((name) => existsSync(join("/usr/lib/python3/dist-packages", name)));
      const packages = process.env.PICO_TEMPLATE_PACKAGES;
      const hints = [
        "Session software: " + tools.join(", ") + ".",
        existsSync("/usr/lib/python3/dist-packages/PIL") ? "Pillow (PIL) is installed for Python image work." : "",
        libraries.length ? "Python libraries: " + libraries.join(", ") + "." : "",
        packages ? "Template extras: " + packages + "." : "",
        "This session's /pico/tools home persists across container replacements. Use ~/.local/bin for executables and npm install -g for Node tools.",
        tools.includes("pip") ? "Use python3 -m pip install in the active session environment." : "",
        "System packages may reset when the container is replaced. Downloads follow session network rules.",
      ];
      return { systemPrompt: event.systemPrompt + "\n\n" + hints.filter(Boolean).join(" ") };
    });
  }

  pi.on("session_start", (_e, ctx) => {
    mode = ctx.mode ?? (ctx.hasUI ? "tui" : "print");
    navigation = undefined;
    publishState(ctx);
    publishInventory();
    // Extension commands can append entries without emitting any turn or tree events.
    // Check two in-memory values while idle, writing only when the position changes.
    clearInterval(leafWatch);
    leafWatch = setInterval(() => {
      if (!busy) publishState(ctx, true);
    }, 200);
    leafWatch.unref();
  });
  pi.on("session_tree", (_e, ctx) => publishState(ctx));
  pi.on("agent_start", (_e, ctx) => {
    busy = true;
    aborted = false;
    publishState(ctx);
    publishInventory();
  });
  pi.on("agent_settled", (e: { aborted?: boolean }, ctx) => {
    busy = false;
    aborted = !!e?.aborted;
    publishState(ctx);
  });
  pi.on("turn_end", (_e, ctx) => publishState(ctx));
  pi.on("session_compact", (_e, ctx) => publishState(ctx));
  pi.on("model_select", (_e, ctx) => publishState(ctx));

  let stateUpdate: NodeJS.Immediate | undefined;
  pi.on("message_end", (_e, ctx) => {
    // Pi emits message_end before persisting the entry. Read context after the append.
    if (stateUpdate) clearImmediate(stateUpdate);
    stateUpdate = setImmediate(() => publishState(ctx));
  });
  pi.on("session_shutdown", (_e, ctx) => {
    clearInterval(leafWatch);
    if (stateUpdate) clearImmediate(stateUpdate);
    busy = false;
    publishState(ctx);
  });

  // ---------------------------------------------------------------- permissions
  pi.on("tool_call", async (event: { toolName: string; input: Record<string, unknown> }, ctx) => {
    const policy = loadPolicy();
    const check = evaluateToolCall(policy, ctx.cwd, event.toolName, event.input ?? {}, toolPathResolver);
    if (check.decision === "deny") return { block: true, reason: check.reason ?? "Blocked by pico permissions." };
    if (check.decision === "ask") {
      if (sessionApprovals.has(event.toolName)) return undefined;
      if (!ctx.hasUI) return { block: true, reason: `Tool "${event.toolName}" needs approval but no UI is attached.` };
      const options = ["Allow once", "Allow for this session", "Deny"];
      const summary = summarizeArgs(event.toolName, event.input ?? {});
      // pico accepts approval titles up to 512 KB: shrink the input preview until the encoded JSON
      // (escapes included) fits, so the card always receives a complete record.
      const encode = (input: unknown) => `${APPROVAL_MARKER}${JSON.stringify({ tool: event.toolName, summary: summary.slice(0, 4000), input })}`;
      let title = encode(event.input);
      if (title.length > 480 * 1024) {
        const full = JSON.stringify(event.input ?? {});
        for (let n = 128 * 1024; title.length > 480 * 1024 && n >= 256; n = Math.floor(n / 2)) title = encode(`${full.slice(0, n)}… (truncated)`);
      }
      const choice = await ctx.ui.select(title, options);
      // The policy may have changed while the user was deciding (e.g. folder access revoked).
      if (choice === "Allow once" || choice === "Allow for this session") {
        const again = evaluateToolCall(loadPolicy(), ctx.cwd, event.toolName, event.input ?? {}, toolPathResolver);
        if (again.decision === "deny") return { block: true, reason: again.reason ?? "Blocked by pico permissions." };
      }
      if (choice === "Allow for this session") {
        sessionApprovals.add(event.toolName);
        writeJsonAtomic("approvals.json", [...sessionApprovals]);
        return undefined;
      }
      if (choice === "Allow once") return undefined;
      return { block: true, reason: `The user denied the "${event.toolName}" tool call.` };
    }
    return undefined;
  });

  // ---------------------------------------------------------------- metrics
  let requestStart: number | null = null;
  let firstTokenAt: number | null = null;
  pi.on("before_provider_request", () => {
    requestStart = Date.now();
    firstTokenAt = null;
  });
  pi.on("message_update", (event: { assistantMessageEvent?: { type?: string } }) => {
    const t = event.assistantMessageEvent?.type ?? "";
    if (firstTokenAt == null && /_(delta|start)$/.test(t) && t !== "start") firstTokenAt = Date.now();
  });
  pi.on(
    "message_end",
    (event: { message?: { role?: string; timestamp?: number; provider?: string; model?: string; usage?: unknown; stopReason?: string } }) => {
      const m = event.message;
      if (!m || m.role !== "assistant") return;
      const endAt = Date.now();
      appendJsonl("metrics.jsonl", {
        type: "assistant",
        messageTs: m.timestamp ?? endAt,
        provider: m.provider ?? "",
        model: m.model ?? "",
        requestStart: requestStart ?? m.timestamp ?? endAt,
        firstTokenAt,
        endAt,
        usage: m.usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        stopReason: m.stopReason,
      });
      requestStart = null;
      firstTokenAt = null;
    },
  );
  pi.on("tool_execution_end", (event: { toolName: string; isError?: boolean; durationMs?: number }) => {
    appendJsonl("metrics.jsonl", { type: "tool", toolName: event.toolName, durationMs: event.durationMs ?? 0, isError: !!event.isError, at: Date.now() });
  });

  // ---------------------------------------------------------------- helper commands
  pi.registerCommand("pico-tree", {
    description: "pico: navigate the session tree to an entry",
    handler: async (args, ctx) => {
      // `/pico-tree <id> [--restore]`: --restore (pico returning to a saved position) never puts
      // text into the editor, so nothing typed or forwarded afterwards gets mixed with it.
      const [target, flag, requestId] = args.trim().split(/\s+/);
      if (!target) return;
      const entry = ctx.sessionManager.getEntry(target);
      let status: TreeNavigation["status"] = "failed";
      try {
        if (!entry || !ctx.navigateTree) return;
        const result = await ctx.navigateTree(target, { summarize: false });
        if (result.cancelled) {
          status = "cancelled";
          return;
        }
        if (flag !== "--restore" && entry?.type === "message" && entry.message?.role === "user") {
          const content = entry.message.content;
          const text =
            typeof content === "string"
              ? content
              : Array.isArray(content)
                ? content
                    .filter((c: any) => c?.type === "text")
                    .map((c: any) => c.text)
                    .join("\n")
                : "";
          ctx.ui.setEditorText?.(text);
        }
        status = "ok";
      } finally {
        // session_tree can fire before other extensions have appended their state.
        // Acknowledge this specific request only after every hook has returned.
        navigation = requestId ? { id: requestId, status } : undefined;
        publishState(ctx);
      }
    },
  });
  pi.registerCommand("pico-reload", {
    description: "pico: reload extensions, skills and context files",
    handler: async (_args, ctx) => {
      await ctx.reload?.();
    },
  });
  pi.registerCommand("pico-inventory", {
    description: "pico: refresh the inventory report",
    handler: () => publishInventory(),
  });
}

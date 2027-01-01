// One SDK runtime owns the transcript, extensions and queues. InteractiveMode
// is the only extension binding. Chat commands and terminal I/O share the
// existing private JSONL pipe through podman exec (or the approved host child).
import { queueIds, changeQueued, agentSteering } from "./queue.mjs";
import { sideRequests } from "./side-agent.mjs";
import { applicationTools } from "./app-tools.mjs";
import { once } from "node:events";
import { createRequire } from "node:module";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { SessionTerminal, SessionUi } from "./session-ui.mjs";
import { failureGuard, serverStatus, configureMcp } from "./mcp.mjs";

const [, , piDir, ...args] = process.argv;
const write = process.stdout.write.bind(process.stdout);
// Console output from extensions must never be parsed as protocol records.
process.stdout.write = process.stderr.write.bind(process.stderr);
const send = (record) => write(JSON.stringify(record) + "\n");
const ui = new SessionUi(send);
const load = (name) => import(pathToFileURL(join(piDir, "dist", name)).href);
const pi = await load("index.js");
const { buildSystemPrompt, buildSystemPromptSections } = await load("core/system-prompt.js");
// Use pi's own builder for the preview and an opaque run-only prompt for
// overrides. Structured sections are otherwise written to the transcript.
function instructions(options, original, draft) {
  const settings = JSON.parse(readFileSync(process.env.PICO_POLICY_FILE, "utf8")).pico;
  const { basePrompt, instructions } = draft ?? settings ?? {};
  const base = basePrompt?.trim() ? buildSystemPrompt({ ...options, customPrompt: basePrompt, forceSystemPrompt: undefined }) : original;
  const extra = [settings?.reminder, instructions].filter(Boolean).join("\n\n");
  return extra ? base + "\n\n" + extra : base;
}
const prompts = new WeakMap();
if (!pi.createAgentSessionRuntime || !pi.InteractiveMode || !pi.parseArgs) {
  throw new Error("This pi version lacks the shared session API. Update pi under Settings → Runtime.");
}
const { builtInExtensions } = await load("extensions/index.js");
// Keep private MCP headers out of process arguments, files and the transcript.
// Buffer any RPC requests arriving in the same chunk as the startup record.
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const backlog = [];
const bufferLine = (line) => backlog.push(line);
input.on("line", bufferLine);
if (process.env.PICO_MCP_INPUT === "1") await once(input, "line");
const selection = process.env.PICO_MCP_INPUT === "1" ? JSON.parse(backlog.shift()) : null;
delete process.env.PICO_MCP_INPUT;
const require = createRequire(join(piDir, "package.json"));
const appTools = applicationTools(send);
const steering = agentSteering(send);
const side = sideRequests(send, pi.createBashTool);
const { StdinBuffer } = await import(pathToFileURL(require.resolve("@earendil-works/pi-tui")).href);
const terminal = new SessionTerminal(send, StdinBuffer);
const flags = pi.parseArgs(args);
if (!flags.session || !flags.sessionDir || !flags.noExtensions || !flags.noSkills || !flags.noPromptTemplates || flags.projectTrustOverride !== false) {
  throw new Error("Cannot verify pico's session and resource restrictions with this pi version.");
}
const agentDir = pi.getAgentDir();
const mcpControl = {};
const extensions = await configureMcp(builtInExtensions, load, agentDir, selection, process.env.PICO_MCP_DISABLED === "1", mcpControl);
const cwd = process.cwd();
const sessionManager = pi.SessionManager.open(flags.session, flags.sessionDir, cwd);
if (flags.name) sessionManager.appendSessionInfo(flags.name);
// Only the first session can inherit a selection made before its transcript existed.
const savedSelection = process.env.PICO_INITIAL_MODEL ? JSON.parse(process.env.PICO_INITIAL_MODEL) : null;
delete process.env.PICO_INITIAL_MODEL;
let subscribed;
let modelWarning;
const currentModel = process.env.PICO_CURRENT_MODEL;
delete process.env.PICO_CURRENT_MODEL;
let providerBus;

function state(session) {
  return {
    sessionFile: session.sessionFile,
    sessionName: session.sessionName,
    model: session.model,
    thinkingLevel: session.thinkingLevel,
    availableThinkingLevels: session.getAvailableThinkingLevels(),
    autoCompactionEnabled: session.autoCompactionEnabled,
  };
}

// pi emits output chunks, but a silent ! command can run for minutes.
// Track the interactive handler (including user_bash hooks) and the SDK method.
// A terminal command normally uses both, so publish only outer transitions.
let shellDepth = 0;
function trackShell(target, method) {
  const run = target[method];
  if (typeof run !== "function") return;
  target[method] = async function (...args) {
    if (++shellDepth === 1) send({ type: "shell_activity", active: true });
    try {
      return await run.apply(this, args);
    } finally {
      if (--shellDepth === 0) send({ type: "shell_activity", active: false });
    }
  };
}

// A growing partial answer and screenshots must not be sent over the pipe
// once per token. The transcript supplies full image data on demand.
function forward(event, session) {
  const { type } = event;
  switch (type) {
    case "message_update": {
      const { partial, message, ...delta } = event.assistantMessageEvent;
      // Unlike pi's JSON mode, the SDK keeps the tool identity in partial.
      // Some providers supply the name or ID after the first chunk.
      if (delta.type === "toolcall_start" || delta.type === "toolcall_delta") {
        const call = (partial ?? event.message)?.content?.[delta.contentIndex];
        if (call?.type === "toolCall") {
          delta.id = call.id;
          delta.toolName = call.name;
          const args = call.arguments;
          if (typeof args?.path === "string") delta.path = args.path.slice(0, 1024);
          // Pi already decodes incomplete JSON, including escaped newlines.
          // Keep the live view small even for multi-megabyte file writes.
          const edit = Array.isArray(args?.edits) ? args.edits.at(-1) : args;
          const text = call.name === "write" ? args?.content : call.name === "edit" ? edit?.newText : args?.command;
          if (typeof text === "string") delta.preview = text.slice(-2048);
        }
      }
      send({ type, assistantMessageEvent: delta });
      break;
    }
    case "message_start":
    case "message_end": {
      const { details, content, ...message } = event.message;
      if (type === "message_end" && message.role === "custom" && typeof details?.picoSteer === "string")
        send({ type: "pico_steer_delivered", deliveryId: details.picoSteer });
      message.content = Array.isArray(content) ? content.filter((part) => part.type !== "image") : content;
      send({ type, message });
      break;
    }
    case "tool_execution_update":
      send({ type, toolCallId: event.toolCallId, partialResult: { content: event.partialResult?.content?.filter((part) => part.type === "text") } });
      break;
    case "tool_execution_end":
    case "turn_end":
    case "agent_end":
      send({ type, toolCallId: event.toolCallId });
      break;
    case "queue_update": {
      queueMicrotask(() => {
        if (session === runtime.session) send({ ...event, queueIds: queueIds(session) });
      });
      break;
    }
    case "tool_execution_start":
    case "agent_start":
    case "agent_settled":
    case "compaction_start":
    case "compaction_end":
    case "auto_retry_start":
    case "auto_retry_end":
    case "session_info_changed":
    case "thinking_level_changed":
    case "bash_execution_update":
      send(event);
  }
}

// Imported and older transcripts can omit usage. The interactive footer reads
// it unconditionally on every branch. Supply neutral values in memory only.
function normalizeUsage(manager) {
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const entry of manager.getEntries()) {
    const record = entry.type === "message" ? entry.message : entry;
    if (record.role !== "assistant" && record.type !== "usage" && !record.usage) continue;
    const u = record.usage;
    if (u?.cost?.total != null && Object.keys(tokens).every((key) => u[key] != null)) continue;
    record.usage = { ...tokens, totalTokens: 0, ...u, cost: { ...tokens, total: 0, ...u?.cost } };
  }
}

async function createSession({ cwd, sessionManager, sessionStartEvent }) {
  normalizeUsage(sessionManager);
  // The same allow-list is reapplied to every /new, /resume and /fork.
  const settingsManager = pi.SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  let boundSession;
  const observeModel = {
    name: "pico-model",
    hidden: true,
    factory(api) {
      providerBus = api.events;
      const repeated = failureGuard();
      api.on("before_agent_start", (event) => {
        const text = instructions(event.systemPromptOptions, event.systemPrompt);
        if (text !== event.systemPrompt) return { systemPrompt: text };
      });
      api.on("agent_start", () => {
        repeated();
        if (boundSession) prompts.set(boundSession, boundSession.systemPrompt);
      });
      api.on("turn_end", async (event, ctx) => {
        if (repeated(event)) {
          send({ type: "mcp_stopped" });
          ctx.abort();
          return;
        }
        if (boundSession) await steering.boundary(boundSession, event, ctx.signal);
      });
      appTools.install(api);
      // A command from the terminal can open a draft. Only a user gesture in
      // the renderer may initiate a separate inference request.
      for (const name of ["side", "btw"])
        api.registerCommand(name, { description: "Open a side question in pico", handler: async (args) => send({ type: "side_open", text: args ?? "" }) });
      api.on("model_select", () => {
        if (boundSession) send({ type: "model_state", ...state(boundSession) });
      });
    },
  };
  const services = await pi.createAgentSessionServices({
    cwd,
    agentDir,
    settingsManager,
    modelRuntimeSignal: AbortSignal.timeout(15000),
    resourceLoaderOptions: {
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noContextFiles: flags.noContextFiles,
      additionalExtensionPaths: flags.extensions.filter((path) => path !== "builtin:mcp" || extensions.some((e) => e.name === "mcp")),
      additionalSkillPaths: flags.skills,
      additionalPromptTemplatePaths: flags.promptTemplates,
      packageCommandOutput: "capture",
      extensionFactories: [...extensions, observeModel],
    },
  });
  const errors = [
    ...services.diagnostics.filter((d) => d.type === "error").map((d) => d.message),
    ...services.resourceLoader.getExtensions().errors.map((e) => e.path + ": " + e.error),
  ];
  if (errors.length) throw new Error(errors.join("\n"));
  const patterns = settingsManager.getEnabledModels();
  const { scopedModels } = patterns?.length
    ? await pi.resolveModelScopeWithDiagnostics(patterns, services.modelRuntime, { signal: AbortSignal.timeout(15000) })
    : {};
  const empty = !sessionManager.buildSessionContext().messages.length;
  const saved = !subscribed && empty ? savedSelection : null;
  let initial =
    scopedModels?.length && empty
      ? (scopedModels.find(({ model }) => model.provider === settingsManager.getDefaultProvider() && model.id === settingsManager.getDefaultModel()) ??
        scopedModels[0])
      : undefined;
  modelWarning = undefined;
  if (empty && currentModel && !saved) {
    const model = services.modelRuntime.getAvailableSnapshot().find((m) => m.provider + "/" + m.id === currentModel);
    if (model) initial = { model };
  }
  if (saved) {
    const model = services.modelRuntime.getAvailableSnapshot().find((m) => m.provider === saved.provider && m.id === saved.modelId);
    if (model) initial = { model, thinkingLevel: saved.thinkingLevel };
    else modelWarning = `Saved model ` + saved.provider + "/" + saved.modelId + " is unavailable. Check the model before sending.";
  }
  const created = await pi.createAgentSessionFromServices({
    services,
    sessionManager,
    sessionStartEvent,
    scopedModels,
    model: initial?.model,
    thinkingLevel: initial?.thinkingLevel,
    tools: flags.tools,
    excludeTools: flags.excludeTools,
  });
  subscribed?.();
  ui.cancel();
  const { session } = created;
  boundSession = session;
  ui.bind(session);
  trackShell(session, "executeBash");
  const unsubscribe = session.subscribe((event) => forward(event, session));
  const release = session.agent.subscribe(async () => {
    if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
  });
  subscribed = () => {
    unsubscribe();
    release();
  };
  if (sessionStartEvent) send({ type: "session_changed", ...state(session) });
  return { ...created, services, diagnostics: services.diagnostics };
}

const runtime = await pi.createAgentSessionRuntime(createSession, { cwd, agentDir, sessionManager });
pi.initTheme(runtime.services.settingsManager.getTheme(), true);
const mode = new pi.InteractiveMode(runtime, {
  terminal,
  startupDiagnostics: runtime.takeUnreportedDiagnostics(),
  modelFallbackMessage: runtime.modelFallbackMessage,
});

trackShell(mode, "handleBashCommand");

function commands(s) {
  return [
    ...s.extensionRunner
      .getRegisteredCommands()
      .filter((c) => c.invocationName !== "side" && c.invocationName !== "btw")
      .map(({ invocationName: name, description, sourceInfo }) => ({ name, description, sourceInfo, source: "extension" })),
    ...s.promptTemplates.map(({ name, description, sourceInfo }) => ({ name, description, sourceInfo, source: "prompt" })),
    ...s.resourceLoader.getSkills().skills.map(({ name, description, sourceInfo }) => ({ name: "skill:" + name, description, sourceInfo, source: "skill" })),
  ];
}

async function handle(command) {
  const s = runtime.session;
  switch (command.type) {
    case "side_ask":
      return side.ask(s, command);
    case "side_cancel":
      return side.cancel(command.requestId);
    case "pico_refresh":
      return appTools.refresh(s.getActiveToolNames(), (names) => s.setActiveToolsByName(names));
    case "pico_steer_pending":
      return steering.arm(s);
    case "pico_message": {
      if (s.isStreaming || s.isCompacting) return { deferred: true };
      // Wait for acceptance, not the entire reply. A failed submission
      // before agent_start must be reported to the sending session.
      return new Promise((resolve, reject) => {
        let accepted = false;
        const off = s.subscribe((e) => {
          if (e.type === "agent_start") {
            accepted = true;
            off();
            resolve();
          }
        });
        s.sendCustomMessage({ customType: "pico · " + command.sender, content: command.text, display: true }, { triggerTurn: true }).then(
          () => {
            off();
            resolve();
          },
          (e) => {
            off();
            if (!accepted) reject(e);
            else send({ type: "pico_delivery_error", error: e.message });
          },
        );
      });
    }
    case "prompt":
      // Acknowledge only after pi accepts the input, without blocking abort
      // or further input on completion of the whole turn.
      return ui.chatInput.run(
        true,
        () =>
          new Promise((resolve, reject) => {
            s.prompt(command.message, {
              source: "rpc",
              images: command.images,
              streamingBehavior: command.streamingBehavior,
              preflightResult: (disposition) => resolve({ disposition }),
            }).then(() => resolve({ disposition: "handled" }), reject);
          }),
      );
    case "abort":
      ui.cancel();
      if (ui.customDialogs.size) terminal.input("\x1b");
      s.abortCompaction();
      s.abortRetry();
      return s.abort();
    case "change_queued":
      return changeQueued(s, command.key, command.previous, command.text);
    case "clear_queue":
      return s.clearQueue();
    case "get_state":
      return { ...state(s), modelWarning, idle: s.isIdle === true && !s.isRetrying };
    case "get_instructions": {
      const options = s.extensionRunner.createCommandContext().getSystemPromptOptions?.();
      if (!options) return { last: prompts.get(s) };
      const draft = command.draft;
      const layers = buildSystemPromptSections(draft?.basePrompt?.trim() ? { ...options, customPrompt: draft.basePrompt } : options);
      return { text: instructions(options, buildSystemPrompt(options), draft), last: prompts.get(s), layers: Object.keys(layers) };
    }
    case "get_mcp":
      return s.getActiveToolNames().filter((name) => /^mcp__.+?__.+/.test(name));
    case "mcp_reserve":
      return mcpControl.reserve?.(command.inactive) ?? false;
    case "mcp_unavailable":
      mcpControl.hide?.(command.name);
      return;
    case "mcp_status":
      return serverStatus(s, command.reconnect);
    case "get_commands":
      return { commands: commands(s) };
    case "get_session_stats":
      return s.getSessionStats();
    case "get_available_models":
      return { models: s.modelRuntime.getAvailableSnapshot() };
    case "get_available_thinking_levels":
      return { levels: s.getAvailableThinkingLevels() };
    case "refresh_models":
      await new Promise((resolve, reject) => {
        const id = setTimeout(() => reject(Error("Model refresh timed out. Restart pi.")), 10000);
        providerBus.emit("pico:models", {
          resolve: () => {
            clearTimeout(id);
            resolve();
          },
          reject: (e) => {
            clearTimeout(id);
            reject(e);
          },
        });
      });
      await s.modelRuntime.refresh({ allowNetwork: false });
      if (!command.modelId) return;
    // An explicit choice in the desktop updates both the service and pi.
    case "set_model": {
      const model = s.modelRuntime.getAvailableSnapshot().find((m) => m.provider === command.provider && m.id === command.modelId);
      if (!model) throw new Error("The selected model is no longer available.");
      return s.setModel(model);
    }
    case "cycle_model":
      return s.cycleModel();
    case "set_thinking_level":
      return s.setThinkingLevel(command.level);
    case "cycle_thinking_level":
      return s.cycleThinkingLevel();
    case "compact":
      return s.compact(command.customInstructions);
    case "set_auto_compaction":
      return s.setAutoCompactionEnabled(command.enabled);
    case "set_compaction_settings": {
      // Isolated workers have their own settings file. Update it under pi's
      // lock so a later model change or /reload keeps the new defaults.
      const manager = s.settingsManager;
      await manager.flush();
      if (!lstatSync(join(agentDir, "settings.json"), { throwIfNoEntry: false })?.isSymbolicLink()) {
        const { FileSettingsStorage } = await load("core/settings-manager.js");
        new FileSettingsStorage(cwd, agentDir).withLock("global", (text) => {
          const current = JSON.parse(text ?? "{}");
          current.compaction = { ...current.compaction, ...command.settings };
          return JSON.stringify(current, null, 2) + "\n";
        });
      }
      await manager.reload();
      const applied = manager.getCompactionSettings();
      if (Object.keys(command.settings).some((field) => applied[field] !== command.settings[field]))
        throw Error("Compaction settings will apply at next start.");
      return;
    }
    case "set_session_name":
      return s.setSessionName(command.name);
    case "bash": {
      const { excludeFromContext, command: text, id } = command;
      const hook = await s.extensionRunner.emitUserBash({ type: "user_bash", command: text, excludeFromContext, cwd: s.sessionManager.getCwd() });
      if (hook?.result) {
        s.recordBashResult(text, hook.result, { excludeFromContext });
        return hook.result;
      }
      return s.executeBash(text, undefined, { excludeFromContext, id, operations: hook?.operations });
    }
    case "abort_bash":
      return s.abortBash();
    case "terminal_command":
      if (ui.editor?.getEditorText() || ui.customDialogs.size || ui.pending.size || mode.activeSelectorToken) {
        throw new Error("Finish the open terminal input before running this command.");
      }
      if (!/^\/[^\x00-\x1f\x7f]+$/u.test(command.text)) throw new Error("Enter a single slash command.");
      terminal.input(command.text + "\r");
      return;
    default:
      throw new Error("Unsupported session command: " + command.type);
  }
}

const ready = mode.init();
async function receive(line) {
  const command = JSON.parse(line);
  if (command.type === "pico_reply") {
    steering.reply(command);
    side.reply(command);
    return appTools.reply(command);
  }
  if (command.type === "extension_ui_response") return ui.answer(command);
  // session_start itself can show dialogs. Deliver their answers while
  // initialization is pending, but never let a chat prompt race startup.
  switch (command.type) {
    case "terminal_visible":
      terminal.attach(command.viewId, command.visible);
      if (terminal.visible) {
        // A fresh xterm has no prior frame. Repaint from the live component
        // tree, including an unfinished prompt, rather than replaying ANSI.
        mode.ui.requestRender(true);
      }
      return;
    case "terminal_resize":
      return terminal.resize(command.cols, command.rows);
    case "terminal_input":
      terminal.input(command.data);
      scheduleDraftCheck();
      return;
  }
  await ready;
  const response = { type: "response", id: command.id, command: command.type };
  try {
    const data = await handle(command);
    if (
      ["set_model", "refresh_models", "cycle_model", "set_thinking_level", "cycle_thinking_level", "set_auto_compaction", "set_compaction_settings"].includes(
        command.type,
      )
    ) {
      send({ type: "model_state", ...state(runtime.session) });
      mode.ui.requestRender();
    }
    send({ ...response, success: true, data });
  } catch (error) {
    send({ ...response, success: false, error: error.message });
  }
}
// Do not copy private terminal text to the renderer or include it in state files.
let draftTimer;
function scheduleDraftCheck() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => send({ type: "terminal_draft", dirty: !!ui.editor?.getEditorText() }), 80);
}

const dispatch = (line) => void receive(line).catch((err) => console.error(err.message));
input.off("line", bufferLine);
input.on("line", dispatch);
for (const line of backlog) dispatch(line);
backlog.length = 0;
input.once("close", () => {
  ui.cancel();
  // EOF may remove the final referenced handle before pi's signal handler
  // has written the last branch position. Bound its cleanup as on the host.
  setTimeout(() => process.exit(1), 4500);
  process.kill(process.pid, "SIGTERM");
});
await ready;
await mode.run();

import { SelectionQuote } from "../files/Review";
import { Timeline, useHistoryWindow } from "./Timeline";
import { Timing, WorkingTime } from "./Timing";
import { inheritGroup } from "../../stores/collaboration";
import { useSideJobs } from "../session/SideChat";
import { openSide } from "../session/side";
import { ChatImageScope } from "./ChatImage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Monitor, SquareTerminal } from "lucide-react";
import type { AssistantMetric, ImageContent, PiMessage, SessionEntry, SessionSummary } from "@shared/types";
import { buildIndex, imagesOf, lastAssistantText, latestLeafUnder, textOf } from "@shared/chat-model";
import { estimateTtft, ttftModel } from "@shared/metrics";
import { BUILTIN_COMMANDS, matchingModels, parseBang, parseSlash, TERMINAL_ONLY_EXTENSION_COMMANDS } from "@shared/slash";
import { confirmDialog } from "../../components/dialogs";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { call, copyText, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useChat, useChatSession } from "../../stores/chat";
import { toast, useUi } from "../../stores/ui";
import { Logo, Spinner } from "../../components/primitives";
import { newSession } from "../../lib/session-setup";
import { RuntimeError } from "../session/RuntimeError";
import { BranchRecovery } from "../session/BranchRecovery";
import { renameSession } from "../sidebar/Sidebar";
import {
  OpenDetails,
  AssistantMessage,
  BashItem,
  BranchSummaryItem,
  CompactionItem,
  CustomItem,
  Marker,
  StreamingMessage,
  ToolCard,
  UserMessage,
} from "./Messages";
import { Notices, QueueChips, StatusBar, Widgets } from "./Dock";
import { Composer } from "./Composer";
import { setComposerDraft } from "./composer-draft";
import { ChangelogModal, ForkModal, HotkeysModal, ModelModal, SessionInfoModal, TreeModal, type ChatModal } from "./ChatModals";
import { useAllMetrics } from "./useAllMetrics";
import "./chat.css";

let bashSeq = 0;

function ChatConversation({ session }: { session: SessionSummary }) {
  const id = session.id;
  const chat = useChatSession(id);
  const runtime = useApp((s) => s.state?.runtime);
  const navigate = useUi((u) => u.navigate);
  const setViewMode = useUi((u) => u.setViewMode);
  const clearEditorText = useChat((c) => c.clearEditorText);
  const [modal, setModal] = useState<ChatModal>(null);
  const [sending, setSending] = useState<{ text: string; images: ImageContent[]; since: number } | null>(null);
  const [commandsVersion, setCommandsVersion] = useState(0);
  const stick = useRef(true);

  const busy = session.status === "running" || session.status === "waiting";

  // ---------------------------------------------------------------- render model
  // Rebuilt only when the transcript or branch changes — not on every streamed token.
  const entries = chat?.entries;
  const leafId = chat?.live.leafId;
  const viewId = JSON.stringify([id, chat?.epoch, chat?.activeTranscript]);
  const history = useHistoryWindow(viewId, entries, leafId);
  const { items, path } = history;
  const durations = useMemo(() => {
    const values = new Map<string, number>();
    for (const m of chat?.metrics ?? []) if (m.type === "tool" && m.toolCallId) values.set(m.toolCallId, m.durationMs);
    return values;
  }, [chat?.metrics]);
  const timing = useMemo(() => ({ clock: chat?.live.clock, durations }), [chat?.live.clock, durations]);

  const metricsByTs = useMemo(() => {
    const m = new Map<number, AssistantMetric>();
    for (const r of chat?.metrics ?? []) if (r.type === "assistant") m.set(r.messageTs, r);
    return m;
  }, [chat?.metrics]);

  // "Estimated TTFT by tokens in": per provider/model linear fit over this profile's answers.
  const allMetrics = useAllMetrics();
  const fits = useMemo(() => {
    const out = new Map<string, ReturnType<typeof ttftModel>>();
    for (const r of allMetrics)
      if (r.type === "assistant" && !out.has(`${r.provider}/${r.model}`)) out.set(`${r.provider}/${r.model}`, ttftModel(allMetrics, r.provider, r.model));
    return out;
  }, [allMetrics]);
  const estFor = useCallback(
    (m: AssistantMetric | undefined) =>
      m ? estimateTtft(fits.get(`${m.provider}/${m.model}`) ?? null, (m.usage.input ?? 0) + (m.usage.cacheWrite ?? 0)) : null,
    [fits],
  );

  // Live messages that finished but are not yet persisted (tool results of
  // persisted assistant messages are collected separately, without mutating memoized items).
  const { pendingItems, extraResults } = useMemo(() => {
    const out: { kind: "user" | "assistant" | "bash"; message: PiMessage; toolResults: Record<string, PiMessage> }[] = [];
    const extra: Record<string, PiMessage> = {};
    if (!chat?.pending.length) return { pendingItems: out, extraResults: extra };
    const persisted = new Set(path.map((e) => e.message?.timestamp).filter(Boolean));
    for (const m of chat.pending) {
      if (m.timestamp && persisted.has(m.timestamp)) continue;
      if (m.role === "toolResult") {
        const owner = [...out].reverse().find((o) => o.kind === "assistant");
        if (owner && m.toolCallId) owner.toolResults[m.toolCallId] = m;
        else if (m.toolCallId) extra[m.toolCallId] = m;
        continue;
      }
      if (m.role === "user") out.push({ kind: "user", message: m, toolResults: {} });
      else if (m.role === "assistant") out.push({ kind: "assistant", message: m, toolResults: {} });
      else if (m.role === "bashExecution") out.push({ kind: "bash", message: m, toolResults: {} });
    }
    return { pendingItems: out, extraResults: extra };
  }, [chat?.pending, path]);

  // A tool often starts after pi has already persisted the calling message.
  // Show its live progress on that card, including when returning from Terminal.
  const toolOwners = useMemo(() => {
    const owners = new Map<string, PiMessage>();
    for (const entry of [...items, ...pendingItems]) {
      if (entry.kind !== "assistant" || !Array.isArray(entry.message.content)) continue;
      for (const block of entry.message.content) if (block.type === "toolCall") owners.set(block.id, entry.message);
    }
    return owners;
  }, [items, pendingItems]);
  const stream = chat?.stream;
  const runningFor = (message: PiMessage) => (stream?.runningTools.some((t) => toolOwners.get(t.id) === message) ? stream.runningTools : undefined);
  const unplaced = stream?.runningTools.filter((t) => !toolOwners.has(t.id));

  const withExtra = (results: Record<string, PiMessage>, message: PiMessage) => {
    if (!Array.isArray(message.content)) return results;
    const ids = message.content.filter((c) => c.type === "toolCall").map((c) => (c as { id: string }).id);
    if (!ids.some((x) => extraResults[x] && !results[x])) return results;
    const merged = { ...results };
    for (const x of ids) if (extraResults[x] && !merged[x]) merged[x] = extraResults[x] as PiMessage;
    return merged;
  };

  const showSending =
    sending &&
    ![...path.map((entry) => entry.message), ...(chat?.pending ?? [])].some((message) => message?.role === "user" && (message.timestamp ?? 0) >= sending.since);

  // ---------------------------------------------------------------- actions
  const branchTo = useCallback(
    async (entryId: string) => {
      await call("session:branch", { sessionId: id, entryId }, "Could not switch branch");
    },
    [id],
  );

  const switchSibling = useCallback(
    (siblingId: string) => {
      if (!entries) return;
      void branchTo(latestLeafUnder(buildIndex(entries), siblingId));
    },
    [entries, branchTo],
  );

  const editMessage = useCallback(
    async (entry: SessionEntry, text: string) => {
      const r = await call("session:branch", { sessionId: id, entryId: entry.id }, "Could not edit");
      if (!r) return false;
      stick.current = true;
      // Keep the original attachments of the edited prompt.
      const images = imagesOf(entry.message?.content);
      const sent = await call("session:prompt", { sessionId: id, text, images: images.length ? images : undefined }, "Could not send");
      if (!sent) useChat.getState().appendToEditor(id, text);
      return !!sent;
    },
    [id],
  );

  const forkAt = useCallback(
    async (entryId: string, position: "before" | "at", prefill?: string) => {
      const s = await call("session:fork", { sessionId: id, entryId, position }, "Fork failed");
      if (!s) return;
      await inheritGroup(id, s);
      if (prefill) setComposerDraft(s.id, prefill);
      navigate({ kind: "session", id: s.id });
      toast("success", "Forked into a new session");
    },
    [id, navigate],
  );

  const openTerminalWith = useCallback(
    async (input: string): Promise<boolean> => {
      // Switch the view only once the terminal accepted the command, so a failure keeps the draft.
      const r = await call("session:terminalCommand", { sessionId: id, text: input }, "Could not open the terminal");
      if (r?.ok) setViewMode(id, "terminal");
      return !!r?.ok;
    },
    [id, setViewMode],
  );

  const runBash = useCallback(
    async (command: string, excludeFromContext: boolean) => {
      const requestId = `bash${++bashSeq}${Date.now()}`;
      useChat.getState().addBash(id, { requestId, startedAt: Date.now(), command, output: "", done: false, exitCode: null, excludeFromContext });
      try {
        const r = await invoke("session:bash", { sessionId: id, command, excludeFromContext, requestId });
        useChat.getState().finishBash(id, requestId, r.exitCode, r.output);
      } catch (err) {
        useChat.getState().finishBash(id, requestId, null, `pico: ${(err as Error).message}`);
      }
    },
    [id],
  );

  /** Handles built-in slash commands natively. Returns true when handled. */
  const runBuiltin = useCallback(
    async (name: string, args: string): Promise<boolean> => {
      const def = BUILTIN_COMMANDS.find((c) => c.name === name);
      if (!def) return false;
      if (def.handling === "terminal") return openTerminalWith(`/${name}${args ? ` ${args}` : ""}`);
      switch (name) {
        case "model": {
          if (!args) {
            setModal({ kind: "model" });
            return true;
          }
          const models = await invoke("session:models", { sessionId: id });
          const [m, other] = matchingModels(models, args);
          if (!m) toast("error", "Unknown model " + args);
          else if (other) setModal({ kind: "model" });
          else await call("session:setModel", { sessionId: id, provider: m.provider, modelId: m.id }, "Could not switch model");
          return true;
        }
        case "thinking":
          if (args) await call("session:setThinking", { sessionId: id, level: args.trim() }, "Could not set thinking level");
          else await call("session:cycleThinking", { sessionId: id });
          return true;
        case "settings":
          navigate({ kind: "page", page: "settings" });
          return true;
        case "login":
        case "logout":
          navigate({ kind: "page", page: "settings", section: "providers" });
          return true;
        case "new":
          await newSession(session.runtime);
          return true;
        case "resume":
          if (useApp.getState().state?.settings.sidebarCollapsed) await useApp.getState().updateSettings({ sidebarCollapsed: false });
          useUi.getState().focusSearch();
          return true;
        case "name":
          if (args) await call("session:update", { sessionId: id, patch: { title: args } }, "Rename failed");
          else await renameSession(session);
          return true;
        case "session":
          setModal({ kind: "session" });
          return true;
        case "tree":
          setModal({ kind: "tree" });
          return true;
        case "fork":
          setModal({ kind: "fork" });
          return true;
        case "clone": {
          const c = await call("session:clone", { sessionId: id }, "Clone failed");
          if (c) {
            await inheritGroup(id, c);
            navigate({ kind: "session", id: c.id });
          }
          return true;
        }
        case "compact":
          await call("session:compact", { sessionId: id, instructions: args || undefined }, "Compaction failed");
          return true;
        case "import": {
          const path = args || (await invoke("app:pickFiles", { title: "Import pi session" }))[0];
          if (path) {
            const s = await call("sessions:import", { path }, "Import failed");
            if (s) navigate({ kind: "session", id: s.id });
          }
          return true;
        }
        case "copy": {
          const t = lastAssistantText(path);
          if (t) await copyText(t);
          else toast("info", "No assistant message to copy yet");
          return true;
        }
        case "export":
          await call(args.trim() === "jsonl" ? "session:exportJsonl" : "session:exportHtml", { sessionId: id }, "Export failed");
          return true;
        case "reload": {
          const r = await call("session:reload", { sessionId: id }, "Reload failed");
          if (r?.ok) {
            setCommandsVersion((v) => v + 1);
            toast("success", "Reloaded extensions, skills, templates and context files");
          }
          return true;
        }
        case "hotkeys":
          setModal({ kind: "hotkeys" });
          return true;
        case "changelog":
          setModal({ kind: "changelog" });
          return true;
        case "quit":
          await call("session:stop", { sessionId: id }, "Stop failed");
          return true;
        default:
          return false;
      }
    },
    [id, navigate, openTerminalWith, path, session],
  );

  const forkBefore = useCallback((e: SessionEntry) => void forkAt(e.id, "before", textOf(e.message?.content)), [forkAt]);
  const forkAfter = useCallback((e: SessionEntry) => void forkAt(e.id, "at"), [forkAt]);
  const trimFrom = useCallback(
    async (entry: SessionEntry) => {
      const confirmed = await confirmDialog({
        title: "Delete from this message?",
        message:
          "Permanently remove this message and its descendants, including tool calls and results. Independent branches, workspace files, original uploads and recorded usage are kept.",
        confirmLabel: "Delete messages",
        danger: true,
      });
      if (confirmed) await call("session:trim", { sessionId: id, entryId: entry.id }, "Could not delete messages");
    },
    [id],
  );

  const onSubmit = useCallback(
    async (text: string, images: ImageContent[], delivery: "steer" | "followUp"): Promise<boolean> => {
      const side = /^\/(?:side|btw)(?:\s+([\s\S]*))?$/.exec(text);
      if (side) {
        if (images.length) {
          toast("warning", "Side questions currently accept text only.");
          return false;
        }
        const job = useSideJobs.getState().jobs[id];
        if (side[1] && (job === "working" || job === "approval")) {
          toast("warning", "A side question is already running. Your message is still in the composer.");
          openSide();
          return false;
        }
        openSide(side[1], !!side[1]);
        return true;
      }
      stick.current = true;
      const bang = parseBang(text);
      if (bang && !images.length) {
        void runBash(bang.command, bang.excludeFromContext);
        return true;
      }
      const slash = parseSlash(text);
      if (slash && !images.length) {
        if (TERMINAL_ONLY_EXTENSION_COMMANDS.has(slash.name)) return openTerminalWith(text); // false keeps the draft
        // Looking up a local command (e.g. /settings or /model) must not launch pi.
        if (BUILTIN_COMMANDS.some((c) => c.name === slash.name)) {
          // A cached extension name must not turn a local action into a launch.
          const commands = session.driver === "shared" ? await invoke("session:commands", { sessionId: id }).catch(() => []) : [];
          if (!commands.some((c) => c.name === slash.name)) return runBuiltin(slash.name, slash.args);
        }
      }
      const preview = !slash && !busy;
      if (preview) setSending({ text, images, since: Date.now() });
      try {
        await invoke("session:prompt", { sessionId: id, text, images, delivery });
        return true;
      } catch (err) {
        // Startup errors already have an inline banner with recovery actions.
        if (!/Podman is required|Podman is unavailable/i.test((err as Error).message)) toast("error", "Could not send", (err as Error).message);
        return false;
      } finally {
        if (preview) setSending(null);
      }
    },
    [id, busy, session.driver, runBash, runBuiltin, openTerminalWith],
  );

  /** Every Stop path (button, Esc anywhere) returns queued messages to the composer. */
  const onAbort = useCallback(async () => {
    // Also covers a running `!` command (and compaction, which pi's abort cancels).
    const r = await call("session:abort", { sessionId: id }, "Stop failed");
    if (r?.restored.length) useChat.getState().appendToEditor(id, r.restored.join("\n"));
    return r?.restored ?? [];
  }, [id]);

  const consumeEditorText = useCallback(() => clearEditorText(id), [clearEditorText, id]);

  if (!chat?.loaded) {
    return (
      <div className="empty" style={{ flex: 1 }}>
        <Spinner />
      </div>
    );
  }

  const empty = !showSending && !items.length && !pendingItems.length && !chat.stream && !chat.bash.length;
  const noRuntime = !runtime?.activeVersion;

  return (
    <div className="chat">
      <SelectionQuote id={id} />
      <OpenDetails.Provider value={history.view.details}>
        <Timing.Provider value={timing}>
          <Timeline
            key={viewId}
            history={history}
            metrics={metricsByTs}
            breaks={chat.live.turnBreaks}
            busy={busy || session.status === "paused" || !!chat.live.clock}
            stick={stick}
            render={(it) => (
              <ErrorBoundary key={it.key} label="message">
                {(() => {
                  switch (it.kind) {
                    case "user":
                      return (
                        <UserMessage
                          key={it.key}
                          entry={it.entry}
                          text={it.text}
                          images={it.images}
                          siblings={it.siblings}
                          busy={busy}
                          sessionId={id}
                          transcript={chat?.activeTranscript}
                          onEdit={editMessage}
                          onFork={forkBefore}
                          onTrim={trimFrom}
                          onSwitchBranch={switchSibling}
                        />
                      );
                    case "assistant":
                      return (
                        <AssistantMessage
                          key={it.key}
                          entry={it.entry}
                          message={it.message}
                          toolResults={withExtra(it.toolResults, it.message)}
                          runningTools={runningFor(it.message)}
                          metric={it.message.timestamp ? metricsByTs.get(it.message.timestamp) : undefined}
                          estTtft={estFor(it.message.timestamp ? metricsByTs.get(it.message.timestamp) : undefined)}
                          siblings={it.siblings}
                          onSwitchBranch={switchSibling}
                          busy={busy}
                          onFork={forkAfter}
                          onTrim={trimFrom}
                        />
                      );
                    case "bash":
                      return <BashItem key={it.key} message={it.message} />;
                    case "custom":
                      return <CustomItem key={it.key} text={it.text} customType={it.customType} />;
                    case "compaction":
                      return <CompactionItem key={it.key} entry={it.entry} summary={it.summary} tokensBefore={it.tokensBefore} />;
                    case "branchSummary":
                      return <BranchSummaryItem key={it.key} summary={it.summary} />;
                    case "marker":
                      return <Marker key={it.key} label={it.label} />;
                    default:
                      return null;
                  }
                })()}
              </ErrorBoundary>
            )}
          >
            {empty && (
              <div className="chat-empty">
                <Logo size={56} />
                <h2>What should pi work on?</h2>
                <p className="muted">
                  {session.runtime === "container" ? (
                    <>
                      <Box size={14} /> Runs in an isolated container. The agent works in <code>/workspace</code>; grant extra folders in the <b>Access</b> tab.
                    </>
                  ) : (
                    <>
                      <Monitor size={14} /> Host session — no isolation; pico permissions still apply to pi tools.
                    </>
                  )}
                </p>
                <div className="chat-suggest">
                  {["Explain what's in the workspace", "Create a small Python CLI with tests", "/hotkeys"].map((s) => (
                    <button key={s} className="btn sm" onClick={() => void onSubmit(s, [], "steer")} disabled={noRuntime || session.archived}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {pendingItems.map((p, i) =>
              p.kind === "user" ? (
                <UserMessage key={`p${i}`} text={textOf(p.message.content)} images={imagesOf(p.message.content)} busy pending />
              ) : p.kind === "bash" ? (
                <BashItem key={`p${i}`} message={p.message} />
              ) : (
                <AssistantMessage
                  key={`p${i}`}
                  message={p.message}
                  toolResults={p.toolResults}
                  runningTools={runningFor(p.message)}
                  metric={p.message.timestamp ? metricsByTs.get(p.message.timestamp) : undefined}
                  busy
                />
              ),
            )}
            {showSending && sending && <UserMessage text={sending.text} images={sending.images} busy pending />}
            {chat.bash
              // Running commands, and failures that never reach the transcript (successful runs are persisted by pi).
              .filter((b) => !b.done || b.exitCode == null)
              .map((b) => (
                <div key={b.requestId} className="msg user-bash">
                  <ToolCard
                    name={b.excludeFromContext ? "!!" : "!"}
                    args={{ command: b.command }}
                    running={!b.done}
                    startedAt={b.startedAt}
                    partial={b.output}
                    result={b.done ? { role: "toolResult", content: b.output, isError: true } : undefined}
                  />
                </div>
              ))}
            {stream &&
              (stream.content.length || !stream.runningTools.length || unplaced?.length ? (
                <StreamingMessage stream={{ ...stream, runningTools: unplaced ?? [] }} />
              ) : null)}
            {busy && !chat.stream && !pendingItems.some((p) => p.kind === "assistant") && (
              <div className="msg assistant streaming">
                <div className="typing" aria-label="Working">
                  <span />
                  <span />
                  <span />
                </div>
              </div>
            )}
          </Timeline>
        </Timing.Provider>
      </OpenDetails.Provider>
      <div className="dock">
        <div className="dock-inner">
          {chat.live.clock && <WorkingTime clock={chat.live.clock} stream={chat.stream} />}
          <div className="dock-stack">
            {chat.live.terminalDialog && (
              <div className="banner">
                <SquareTerminal size={16} />
                <span className="grow">An extension needs input in the terminal.</span>
                <button className="btn sm primary" onClick={() => setViewMode(id, "terminal")}>
                  Show terminal
                </button>
              </div>
            )}
            {!session.hostApproved && (
              <div className="banner warn">
                <span className="grow">
                  This session runs directly on your computer (no container) and was not created here — for example, it came with an imported profile. Its
                  extensions would run with your permissions.
                </span>
                <button
                  className="btn sm"
                  onClick={async () => {
                    const ok = await confirmDialog({
                      title: "Run this session on your computer?",
                      message:
                        "pi and the profile's extensions will run without container isolation, with access to your files. Only allow sessions you trust.",
                      confirmLabel: "Allow on this computer",
                      danger: true,
                    });
                    if (ok) await call("session:approveHost", { sessionId: id }, "Could not approve");
                  }}
                >
                  Allow on this computer
                </button>
              </div>
            )}
            {session.branchRecoveryAvailable && session.hostApproved && <BranchRecovery session={session} />}
            {(session.status === "unknown" || (session.status === "error" && !session.branchRecoveryAvailable)) &&
              session.statusDetail &&
              session.hostApproved && <RuntimeError session={session} key={session.statusDetail} />}
            {noRuntime && (
              <div className="banner warn">
                <span className="grow">The pi runtime is not installed.</span>
                <button className="btn sm primary" onClick={() => navigate({ kind: "page", page: "settings", section: "runtime" })}>
                  Install pi
                </button>
              </div>
            )}
            <Notices sessionId={id} chat={chat} />
          </div>
          <QueueChips
            sessionId={id}
            chat={chat}
            onEdit={async () => {
              const r = await call("session:clearQueue", { sessionId: id }, "Could not edit the queue");
              if (r?.restored.length) useChat.getState().appendToEditor(id, r.restored.join("\n"));
            }}
          />
          {chat.transcripts.length > 1 && (
            <div className="transcripts">
              <span className="muted">Transcript</span>
              <select
                className="select sm"
                value={chat.activeTranscript ?? ""}
                disabled={busy}
                aria-label="Active transcript"
                onChange={(e) => void call("session:switchTranscript", { sessionId: id, transcript: e.target.value }, "Could not switch transcript")}
              >
                {chat.transcripts.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/\.jsonl$/, "").replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-\d\d-\d+Z_/, "$1 $2:$3 · ")}
                  </option>
                ))}
              </select>
              <span className="muted grow ellipsis">created by /new, /fork or /clone in the terminal</span>
            </div>
          )}
          <Widgets chat={chat} placement="aboveEditor" />
          <Composer
            sessionId={id}
            initialDraft={chat.draft}
            busy={busy}
            interruptible={busy || !!session.shellActive || !!chat.live.isCompacting || chat.bash.some((b) => !b.done)}
            disabled={noRuntime || session.archived || session.status === "unknown" || session.status === "paused" || !!session.branchRecoveryAvailable}
            disabledReason={
              session.archived
                ? "Unarchive this session to send a message."
                : session.status === "unknown"
                  ? "Retry the container check before sending messages."
                  : session.branchRecoveryAvailable
                    ? "Choose a branch to continue."
                    : session.status === "paused"
                      ? "Session is paused — resume it to continue."
                      : "Install the pi runtime first."
            }
            editorText={chat.editorText}
            editorMode={chat.editorMode}
            onEditorTextConsumed={consumeEditorText}
            onSubmit={onSubmit}
            onAbort={onAbort}
            onDoubleEscape={() => setModal({ kind: "tree" })}
            onCycleModel={() => void call("session:cycleModel", { sessionId: id }, "Could not cycle model")}
            onCycleThinking={() => void call("session:cycleThinking", { sessionId: id }, "Could not cycle thinking")}
            commandsVersion={session.driver === "shared" && session.status !== "starting" ? commandsVersion : -1}
          />
          <Widgets chat={chat} placement="belowEditor" />
          <StatusBar chat={chat} session={session} fit={chat.live.model ? (fits.get(chat.live.model.provider + "/" + chat.live.model.id) ?? null) : null} />
        </div>
      </div>
      {modal?.kind === "model" && <ModelModal sessionId={id} onClose={() => setModal(null)} />}
      {modal?.kind === "tree" && <TreeModal sessionId={id} onClose={() => setModal(null)} onSwitch={(entryId) => void branchTo(entryId)} />}
      {modal?.kind === "fork" && <ForkModal sessionId={id} onClose={() => setModal(null)} onFork={(entryId, text) => void forkAt(entryId, "before", text)} />}
      {modal?.kind === "session" && <SessionInfoModal session={session} onClose={() => setModal(null)} />}
      {modal?.kind === "hotkeys" && <HotkeysModal onClose={() => setModal(null)} />}
      {modal?.kind === "changelog" && <ChangelogModal onClose={() => setModal(null)} />}
    </div>
  );
}

export function ChatView({ session }: { session: SessionSummary }) {
  return (
    <ChatImageScope sessionId={session.id}>
      <ChatConversation session={session} />
    </ChatImageScope>
  );
}

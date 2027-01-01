import { invoke } from "../../lib/api";
import { FileLink } from "../files/FileLink";
import { useCollaboration } from "../../stores/collaboration";
import { ToolDuration } from "./Timing";
import { openSide } from "../session/side";
import { MessagesSquare } from "lucide-react";
import { useUi } from "../../stores/ui";
import { useApp } from "../../stores/app";
import { createContext, memo, useCallback, useContext, useState } from "react";
import {
  ScanText,
  AlertCircle,
  ArrowDownToLine,
  ArrowUpFromLine,
  Clock,
  Gauge,
  Timer,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  FileText,
  FolderSearch,
  GitFork,
  Layers,
  ListTree,
  Pencil,
  Search,
  SquarePen,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { StreamState, ToolDraft } from "@shared/ipc";
import type { AssistantMetric, ChatImageContent, ContentBlock, PiMessage, SessionEntry } from "@shared/types";
import { rawMessageText, textOf, type Siblings } from "@shared/chat-model";
import { thoughtKey, toolKey } from "@shared/turns";
import { deriveMetric } from "@shared/metrics";
import { formatCost, formatDuration, formatRate, formatTokens } from "@shared/format";
import { Spinner } from "../../components/primitives";
import { CopyButton, Markdown } from "./Markdown";
import { MessageImage } from "./ChatImage";

// ---------------------------------------------------------------- helpers

function toolIcon(name: string) {
  switch (name) {
    case "bash":
    case "powershell":
      return <Terminal size={14} />;
    case "read":
      return <FileText size={14} />;
    case "edit":
      return <SquarePen size={14} />;
    case "write":
      return <Pencil size={14} />;
    case "grep":
      return <Search size={14} />;
    case "find":
    case "ls":
      return <FolderSearch size={14} />;
    case "codemode":
      return <Code2 size={14} />;
    default:
      return <Wrench size={14} />;
  }
}

function toolSummary(name: string, args: Record<string, unknown>): string {
  if (typeof args.command === "string") return args.command.slice(0, 300).split("\n", 1)[0] ?? "";
  if (typeof args.path === "string") {
    const extra =
      name === "grep" && typeof args.pattern === "string"
        ? ` /${args.pattern}/`
        : name === "find" && typeof args.pattern === "string"
          ? ` ${args.pattern}`
          : "";
    return `${args.path}${extra}`;
  }
  if (typeof args.pattern === "string") return args.pattern;
  const s = JSON.stringify(args);
  return s.length > 120 ? `${s.slice(0, 120)}…` : s;
}

function langOf(path: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    mjs: "javascript",
    jsx: "jsx",
    py: "python",
    rs: "rust",
    go: "go",
    md: "markdown",
    json: "json",
    sh: "bash",
    yml: "yaml",
    yaml: "yaml",
    css: "css",
    html: "xml",
    toml: "ini",
  };
  return map[ext] ?? "";
}

function CodeText({ text, max = 4000 }: { text: string; max?: number }) {
  const [all, setAll] = useState(false);
  const long = text.length > max;
  return (
    <div className="tool-out">
      <pre>{all || !long ? text : `${text.slice(0, max)}\n…`}</pre>
      {long && (
        <button className="btn xs ghost" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all (${formatTokens(text.length)} chars)`}
        </button>
      )}
    </div>
  );
}

function DiffView({ edits }: { edits: { oldText: string; newText: string }[] }) {
  return (
    <div className="diff">
      {edits.map((e, i) => (
        <div key={i} className="diff-hunk">
          {e.oldText.split("\n").map((l, j) => (
            <div key={`o${j}`} className="diff-del">
              <span>-</span>
              {l}
            </div>
          ))}
          {e.newText.split("\n").map((l, j) => (
            <div key={`n${j}`} className="diff-add">
              <span>+</span>
              {l}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// Virtual rows can unmount when scrolling. Remember explicit disclosures
// per transcript without keeping their bodies or decoded images mounted.
export const OpenDetails = createContext<{ positions: Map<string, number>; setOpen: (key: string, open: boolean) => void } | null>(null);
function useDisclosure(key?: string) {
  const details = useContext(OpenDetails);
  const [open, setOpen] = useState(() => !!key && !!details?.positions.has(key));
  return [
    open,
    (value: boolean) => {
      if (key) details?.setOpen(key, value);
      setOpen(value);
    },
  ] as const;
}

// ---------------------------------------------------------------- tool card

function Delivery({ target, result }: { target: string; result?: PiMessage }) {
  const route = useUi((s) => s.route);
  const sessions = useApp((s) => s.sessions);
  const source = sessions.find((x) => route.kind === "session" && x.id === route.id);
  const recipient = sessions.find((x) => x.id === target);
  const parent = sessions.find((x) => x.id === source?.parentId);
  const receipt = safeParse(result ? textOf(result.content) : "");
  const status = useCollaboration((s) =>
    receipt?.deliveryId ? s.data?.audit.find((e) => e.deliveryId === receipt.deliveryId && e.from === source?.id && e.to === target) : undefined,
  );
  const label = result?.isError ? "Not delivered" : (status?.detail ?? (typeof receipt?.status === "string" ? receipt.status : "Sending"));
  return (
    <div className="row wrap" style={{ padding: "5px 12px", fontSize: 12, overflowWrap: "anywhere" }}>
      {parent && <span className="muted">Parent · {parent.title}</span>}
      <span>
        {source?.title} → {recipient?.title ?? target}
      </span>
      <b>{label}</b>
      {status && <time>{new Date(status.at).toLocaleString()}</time>}
      {recipient && (
        <button className="btn xs" onClick={() => useUi.getState().navigate({ kind: "session", id: target })}>
          View session
        </button>
      )}
    </div>
  );
}
export function ToolCard({
  startedAt,
  messageId,
  toolId,
  name,
  args: rawArgs,
  result,
  running,
  partial,
  draft,
}: {
  name: string;
  startedAt?: number;
  messageId?: string | number;
  toolId?: string;
  args: Record<string, unknown> | null | undefined;
  result?: PiMessage;
  running?: boolean;
  partial?: string;
  draft?: ToolDraft & { argsText: string };
}) {
  const [open, setOpen] = useDisclosure(toolId ? toolKey(messageId, toolId) : undefined);
  const [showPreview, setShowPreview] = useState<boolean>();
  const expanded = draft ? (showPreview ?? !!draft.preview) : open;
  const isError = !!result?.isError;
  const showBody = !draft && (open || !!(running && partial));
  const out = showBody && result ? textOf(result.content) : partial;
  // Tool arguments come from the model / transcript: render only well-formed shapes.
  const a: Record<string, unknown> = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};
  const editList =
    showBody && name === "edit" && Array.isArray(a.edits) ? a.edits.filter((e) => e && typeof e.oldText === "string" && typeof e.newText === "string") : [];
  const edits = editList.length ? (editList as { oldText: string; newText: string }[]) : null;
  return (
    <div className={`tool-card${isError ? " error" : ""}${running ? " running" : ""}`}>
      <button className="tool-head" onClick={() => (draft ? setShowPreview(!expanded) : setOpen(!open))} aria-expanded={expanded}>
        <span className="tool-icon">{toolIcon(name)}</span>
        <span className="tool-name">{name}</span>
        <span className="tool-sum ellipsis mono">{draft ? draft.path : toolSummary(name, a)}</span>
        {draft && (
          <span className="tool-progress" title="The model is preparing the tool input. The tool has not run yet.">
            Preparing{draft.received > 0 && ` · ${draft.received.toLocaleString()} chars`}
          </span>
        )}
        {running ? <Spinner /> : isError ? <X size={14} className="tool-err" /> : result ? <Check size={14} className="tool-ok" /> : null}
        <ToolDuration startedAt={running ? startedAt : undefined} duration={result?.durationMs} toolId={toolId} />
        <ChevronDown size={14} className={`chev${expanded ? " open" : ""}`} />
      </button>
      {draft && expanded && (
        <div className="tool-preview">
          <pre>{draft.preview ?? draft.argsText}</pre>
        </div>
      )}
      {name === "pico_send" && typeof a.target === "string" && <Delivery target={a.target} result={result} />}
      {showBody && (
        <div className="tool-body">
          {typeof a.path === "string" && <FileLink kind="tool" path={a.path} offset={typeof a.offset === "number" ? a.offset : undefined} />}
          {edits ? (
            <DiffView edits={edits} />
          ) : name === "write" && typeof a.content === "string" ? (
            <CodeText text={a.content} />
          ) : name === "bash" && typeof a.command === "string" ? (
            <pre className="tool-cmd">$ {a.command}</pre>
          ) : (
            <pre className="tool-args">{JSON.stringify(a, null, 2)}</pre>
          )}
          {out != null && out !== "" && (
            <>
              <div className="tool-label">{running ? "Output (live)" : isError ? "Error" : "Result"}</div>
              <CodeText text={out} />
            </>
          )}
          {result?.content && Array.isArray(result.content) && result.content.some((c) => c.type === "image") && (
            <div className="msg-images">
              {result.content
                .filter((c) => c.type === "image")
                .map((img, i) => (
                  <MessageImage key={i} image={img} alt="Tool output" />
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- thinking

export function ThinkingBlock({ text, live, detail }: { text: string; live?: boolean; detail?: string }) {
  const [open, setOpen] = useDisclosure(detail);
  const positions = useContext(OpenDetails)?.positions;
  const restoreScroll = useCallback(
    (el: HTMLDivElement | null) => {
      if (el && detail) el.scrollTop = positions?.get(detail) ?? 0;
    },
    [positions, detail],
  );
  if (!text.trim() && !live) return null;
  return (
    <div className={`thinking${open ? " open" : ""}`} data-thought={detail}>
      <button className="thinking-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Brain size={14} />
        <span>{live ? "Thinking…" : "Thought process"}</span>
        <ChevronDown size={14} className={`chev${open ? " open" : ""}`} />
      </button>
      {open && (
        <div
          className="thinking-body"
          ref={restoreScroll}
          onScroll={(e) => {
            if (detail && positions?.has(detail)) positions.set(detail, e.currentTarget.scrollTop);
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- metrics line

export function MetricsLine({ m, estTtft }: { m: AssistantMetric; estTtft?: number | null }) {
  const d = deriveMetric(m);
  const cached = d.cacheRead > 0 ? ` (${formatTokens(d.cacheRead)} cached)` : "";
  return (
    <div
      className="metrics-line"
      title="TTFT = time from request to first streamed token · read = input read speed · in = input tokens · out = output tokens · tok/s = output speed"
    >
      <span title={estTtft != null ? "Measured time to first token · estimate from this model's TTFT-vs-input-tokens fit" : "Time to first token"}>
        <Timer size={12} /> {formatDuration(d.ttftMs)} TTFT{estTtft != null && <span className="est"> (est. {formatDuration(estTtft)})</span>}
      </span>
      <span title="Input tokens">
        <ArrowDownToLine size={12} /> {formatTokens(d.inputTokens + d.cacheRead + d.cacheWrite)} in{cached}
      </span>
      <span
        title={`Read speed: ${formatTokens(d.readTokens)} tokens read (uncached input) ÷ time to first token. Includes network latency, so the model's real prompt processing is at least this fast.`}
      >
        <ScanText size={12} /> {formatRate(d.readTps)} read
      </span>
      <span title="Output tokens">
        <ArrowUpFromLine size={12} /> {formatTokens(d.outputTokens)} out
      </span>
      <span title="Output speed: generated tokens per second while streaming">
        <Gauge size={12} /> {formatRate(d.outputTps)}
      </span>
      <span title="Total duration">
        <Clock size={12} /> {formatDuration(d.durationMs)}
      </span>
      {d.cost > 0 && <span title="Cost">{formatCost(d.cost)}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- branch switcher

export function BranchSwitcher({ siblings, onSwitch, disabled }: { siblings: Siblings; onSwitch: (id: string) => void; disabled?: boolean }) {
  const prev = siblings.ids[siblings.index - 1];
  const next = siblings.ids[siblings.index + 1];
  return (
    <span className="branch-sw" title="Branches created by editing this message">
      <button className="icon-btn sm" disabled={disabled || !prev} onClick={() => prev && onSwitch(prev)} aria-label="Previous branch">
        <ChevronLeft size={14} />
      </button>
      <span className="mono">
        {siblings.index + 1}/{siblings.total}
      </span>
      <button className="icon-btn sm" disabled={disabled || !next} onClick={() => next && onSwitch(next)} aria-label="Next branch">
        <ChevronRight size={14} />
      </button>
    </span>
  );
}

// ---------------------------------------------------------------- user message

function ReferenceText({ text }: { text: string }) {
  const parts = text.split(/(@\[[^\]\n]+\]\(pico:\/\/session\/[\w-]+\))/g);
  return (
    <>
      {parts.map((part, i) => {
        const match = /^@\[(.+)\]\(pico:\/\/session\/([\w-]+)\)$/.exec(part);
        if (!match) return part;
        const id = match[2]!;
        return (
          <button
            key={i}
            className="session-reference"
            title="Open referenced session"
            onClick={() => {
              if (useApp.getState().sessions.some((s) => s.id === id)) useUi.getState().navigate({ kind: "session", id });
            }}
          >
            @{match[1]}
          </button>
        );
      })}
    </>
  );
}
const edits = new Map<string, string>();
export const UserMessage = memo(function UserMessage({
  entry,
  text,
  images,
  siblings,
  busy,
  pending,
  sessionId,
  transcript,
  onEdit,
  onFork,
  onTrim,
  onSwitchBranch,
}: {
  entry?: SessionEntry;
  text: string;
  images: ChatImageContent[];
  siblings?: Siblings | null;
  busy: boolean;
  pending?: boolean;
  sessionId?: string;
  transcript?: string | null;
  onEdit?: (entry: SessionEntry, text: string) => Promise<boolean>;
  onFork?: (entry: SessionEntry) => void;
  onTrim?: (entry: SessionEntry) => void;
  onSwitchBranch?: (id: string) => void;
}) {
  const profileId = useApp((s) => s.state?.activeProfile?.id);
  const scope = JSON.stringify([profileId, sessionId]) + ":";
  const key = scope + JSON.stringify([transcript, entry?.id]);
  const [editing, setEditing] = useState(() => edits.has(key));
  const [draft, setDraft] = useState(() => edits.get(key) ?? text);
  const [saving, setSaving] = useState(false);
  const track = (value?: string) => {
    if (value === undefined) edits.delete(key);
    else edits.set(key, value);
    if (sessionId && profileId)
      void invoke("session:draft", { profileId, sessionId, area: "edits", dirty: [...edits.keys()].some((k) => k.startsWith(scope)) }).catch(() => undefined);
  };
  const cancel = () => {
    track();
    setEditing(false);
  };
  const save = async () => {
    if (!entry || saving || !draft.trim()) return;
    setSaving(true);
    try {
      if (await onEdit?.(entry, draft)) cancel();
    } finally {
      setSaving(false);
    }
  };
  const [raw, setRaw] = useState(false);
  return (
    <div className={`msg user${pending ? " pending" : ""}`}>
      {editing && entry ? (
        <div className="user-edit">
          <textarea
            className="textarea"
            value={draft}
            autoFocus
            rows={Math.min(14, Math.max(3, draft.split("\n").length + 1))}
            disabled={saving}
            onChange={(e) => {
              setDraft(e.target.value);
              track(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") cancel();
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && draft.trim()) {
                void save();
              }
            }}
          />
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <span className="muted grow" style={{ fontSize: 12 }}>
              Creates a conversation branch. Files keep their current contents.
            </span>
            <button className="btn sm" disabled={saving} onClick={cancel}>
              Cancel
            </button>
            <button
              className="btn sm primary"
              disabled={saving || !draft.trim()}
              onClick={() => {
                void save();
              }}
            >
              Save & send
            </button>
          </div>
        </div>
      ) : (
        <div className="bubble">
          {images.length > 0 && (
            <div className="msg-images">
              {images.map((img, i) => (
                <MessageImage key={i} image={img} alt="Attachment" />
              ))}
            </div>
          )}
          {raw ? (
            <pre className="raw">{text}</pre>
          ) : (
            <div className="user-text">
              <ReferenceText text={text} />
            </div>
          )}
        </div>
      )}
      {!editing && entry && (
        <div className="msg-actions">
          {siblings && onSwitchBranch && <BranchSwitcher siblings={siblings} onSwitch={onSwitchBranch} disabled={busy} />}
          <button
            className="icon-btn sm"
            title="Edit conversation on a new branch · files stay as they are"
            aria-label="Edit message"
            disabled={busy}
            onClick={() => {
              setDraft(text);
              track(text);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
          {onTrim && (
            <button className="icon-btn sm" title="Delete from here" aria-label="Delete from here" disabled={busy} onClick={() => onTrim(entry)}>
              <Trash2 size={14} />
            </button>
          )}
          <button
            className="icon-btn sm"
            title="Fork here with a copy of the current workspace · linked folders stay shared"
            aria-label="Fork from here"
            onClick={() => onFork?.(entry)}
          >
            <GitFork size={14} />
          </button>
          <button className={`icon-btn sm${raw ? " active" : ""}`} title="Show exact stored text" aria-label="Toggle raw text" onClick={() => setRaw(!raw)}>
            <Code2 size={14} />
          </button>
          <CopyButton text={text} />
        </div>
      )}
    </div>
  );
});

// ---------------------------------------------------------------- assistant message

function AssistantBody({
  messageId,
  content,
  toolResults,
  live,
  runningTools,
}: {
  messageId?: string | number;
  content: ContentBlock[] | StreamState["content"];
  toolResults?: Record<string, PiMessage>;
  live?: boolean;
  runningTools?: StreamState["runningTools"];
}) {
  let thought = 0;
  return (
    <>
      {content.map((c, i) => {
        if (c.type === "text") return c.text ? <Markdown key={i} text={c.text} /> : null;
        if (c.type === "thinking") {
          const key = messageId != null ? thoughtKey(messageId, thought++) : undefined;
          return <ThinkingBlock key={key ?? i} detail={key} text={c.thinking} live={live && i === content.length - 1} />;
        }
        if (c.type === "toolCall") {
          const id = c.id;
          const draft = "argsText" in c && c.draft ? { ...c.draft, argsText: c.argsText } : undefined;
          const args = "arguments" in c ? c.arguments : draft ? undefined : safeParse(c.argsText);
          const running = runningTools?.find((t) => t.id === id);
          return (
            <ToolCard
              key={draft ? `draft-${i}` : id || i}
              messageId={messageId}
              toolId={id}
              startedAt={running?.activeStart ?? running?.startedAt}
              name={c.name}
              args={args}
              draft={draft}
              result={toolResults?.[id]}
              running={!!running || (live && !toolResults?.[id])}
              partial={running?.partial}
            />
          );
        }
        if (c.type === "image") return <MessageImage key={i} image={c} alt="Assistant image" />;
        return null;
      })}
    </>
  );
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return s ? { arguments: s } : {};
  }
}

export const AssistantMessage = memo(function AssistantMessage({
  entry,
  message,
  toolResults,
  runningTools,
  metric,
  estTtft,
  onFork,
  onTrim,
  siblings,
  onSwitchBranch,
  busy,
}: {
  entry?: SessionEntry;
  message: PiMessage;
  toolResults: Record<string, PiMessage>;
  runningTools?: StreamState["runningTools"];
  metric?: AssistantMetric;
  /** Estimated TTFT for this answer's input size (per-model fit) */
  estTtft?: number | null;
  onFork?: (entry: SessionEntry) => void;
  onTrim?: (entry: SessionEntry) => void;
  siblings?: Siblings | null;
  onSwitchBranch?: (id: string) => void;
  busy: boolean;
}) {
  const [raw, setRaw] = useState(false);
  const content = Array.isArray(message.content) ? message.content : [{ type: "text" as const, text: String(message.content ?? "") }];
  const text = textOf(message.content);
  const errored = message.stopReason === "error" || message.stopReason === "aborted";
  return (
    <div className="msg assistant">
      {raw ? (
        <pre className="raw">{rawMessageText(message)}</pre>
      ) : (
        <AssistantBody messageId={message.timestamp ?? entry?.id} content={content} toolResults={toolResults} runningTools={runningTools} />
      )}
      {errored && (
        <div className={`msg-error${message.stopReason === "aborted" ? " aborted" : ""}`}>
          <AlertCircle size={14} /> {message.stopReason === "aborted" ? "Interrupted" : message.errorMessage || "The model returned an error"}
        </div>
      )}
      <div className="msg-foot">
        {metric && <MetricsLine m={metric} estTtft={estTtft} />}
        {entry && (
          <div className="msg-actions">
            {siblings && onSwitchBranch && <BranchSwitcher siblings={siblings} onSwitch={onSwitchBranch} disabled={busy} />}
            {text && !content.some((b) => b.type === "toolCall") && (
              <button
                className="icon-btn sm"
                title="Ask in side chat"
                aria-label="Ask in side chat"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  const sel = window.getSelection();
                  const quote = (sel?.anchorNode && e.currentTarget.closest(".assistant")?.contains(sel.anchorNode) && sel.toString().trim()) || text;
                  openSide("> " + quote.slice(0, 3500).replaceAll("\n", "\n> ") + "\n\n");
                }}
              >
                <MessagesSquare size={14} />
              </button>
            )}
            {text && <CopyButton text={text} label="Copy answer" />}
            <button
              className={`icon-btn sm${raw ? " active" : ""}`}
              title="Show exact stored content"
              aria-label="Toggle raw content"
              onClick={() => setRaw(!raw)}
            >
              <Code2 size={14} />
            </button>
            {onTrim && (
              <button className="icon-btn sm" title="Delete from here" aria-label="Delete from here" disabled={busy} onClick={() => onTrim(entry)}>
                <Trash2 size={14} />
              </button>
            )}
            <button
              className="icon-btn sm"
              title="Fork here with a copy of the current workspace · linked folders stay shared"
              aria-label="Fork at this answer"
              onClick={() => onFork?.(entry)}
            >
              <GitFork size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export function StreamingMessage({ stream }: { stream: StreamState }) {
  const hasContent = stream.content.some((c) => (c.type === "text" ? c.text : c.type === "thinking" ? c.thinking : true));
  return (
    <div className="msg assistant streaming">
      {hasContent ? (
        <AssistantBody messageId={stream.messageTs} content={stream.content} live runningTools={stream.runningTools} />
      ) : (
        stream.runningTools.map((t) => (
          <ToolCard
            key={t.id}
            messageId={stream.messageTs}
            toolId={t.id}
            startedAt={t.activeStart ?? t.startedAt}
            name={t.name}
            args={(t.args as Record<string, unknown>) ?? {}}
            running
            partial={t.partial}
          />
        ))
      )}
      {!hasContent && !stream.runningTools.length && (
        <div className="typing" aria-label="Waiting for the model">
          <span />
          <span />
          <span />
        </div>
      )}
      {hasContent && stream.content.at(-1)?.type !== "toolCall" && <span className="caret" />}
    </div>
  );
}

// ---------------------------------------------------------------- misc items

export function BashItem({ message }: { message: PiMessage }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="msg user-bash">
      <div className="tool-card">
        <button className="tool-head" onClick={() => setOpen(!open)}>
          <span className="tool-icon">
            <Terminal size={14} />
          </span>
          <span className="tool-name">{message.excludeFromContext ? "!!" : "!"}</span>
          <span className="tool-sum ellipsis mono">{String(message.command ?? "")}</span>
          {message.exitCode != null && <span className={`pill ${message.exitCode === 0 ? "ok" : "danger"}`}>exit {message.exitCode}</span>}
          <ChevronDown size={14} className={`chev${open ? " open" : ""}`} />
        </button>
        {open && (
          <div className="tool-body">
            <CodeText text={String(message.output ?? "")} />
          </div>
        )}
      </div>
    </div>
  );
}

export function CompactionItem({ summary, tokensBefore, entry }: { summary: string; tokensBefore?: number; entry: SessionEntry }) {
  const [open, setOpen] = useDisclosure("compaction:" + entry.id);
  const at = new Date(entry.timestamp);
  return (
    <div className="marker-block">
      <button className="marker" onClick={() => setOpen(!open)}>
        <Layers size={13} /> Context compacted
        {Number.isFinite(at.getTime()) && " · " + at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
        {tokensBefore ? ` (from ${formatTokens(tokensBefore)} tokens)` : ""} <ChevronDown size={12} className={`chev${open ? " open" : ""}`} />
      </button>
      {open && (
        <div className="marker-body">
          <Markdown text={summary} />
        </div>
      )}
    </div>
  );
}

export function BranchSummaryItem({ summary }: { summary: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="marker-block">
      <button className="marker" onClick={() => setOpen(!open)}>
        <ListTree size={13} /> Summary of an abandoned branch <ChevronDown size={12} className={`chev${open ? " open" : ""}`} />
      </button>
      {open && (
        <div className="marker-body">
          <Markdown text={summary} />
        </div>
      )}
    </div>
  );
}

export function CustomItem({ text, customType }: { text: string; customType: string }) {
  return (
    <div className="msg custom">
      <div className="custom-tag">{customType.startsWith("pico · ") ? "Delivered · " + customType.slice(7) + " → this session" : customType}</div>
      <Markdown text={text} />
    </div>
  );
}

export function Marker({ label }: { label: string }) {
  return (
    <div className="marker-block">
      <span className="marker static">{label}</span>
    </div>
  );
}

import { binding, commands, commandIds } from "@shared/appearance";
import { useSettings } from "../../stores/app";
import { useEffect, useMemo, useState } from "react";
import { GitBranch, Keyboard, ListTree, ScrollText } from "lucide-react";
import type { PiModel, SessionEntry, SessionSummary } from "@shared/types";
import { activePath, buildIndex, textOf } from "@shared/chat-model";
import { aggregate } from "@shared/metrics";
import { formatCost, formatTokens } from "@shared/format";
import { call, invoke } from "../../lib/api";
import { useChatSession } from "../../stores/chat";
import { Modal, Spinner, Toggle } from "../../components/primitives";
import { Markdown } from "./Markdown";

export type ChatModal = { kind: "model" } | { kind: "tree" } | { kind: "fork" } | { kind: "session" } | { kind: "hotkeys" } | { kind: "changelog" } | null;

export function ModelModal({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [models, setModels] = useState<PiModel[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    void invoke("session:models", { sessionId })
      .then(setModels)
      .catch(() => setModels([]));
  }, [sessionId]);
  const list = (models ?? []).filter((m) => `${m.provider}/${m.id} ${m.name ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title="Select a model" onClose={onClose}>
      <input
        className="input"
        style={{ width: "100%", marginBottom: 10 }}
        data-initial-focus
        placeholder="Search models"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {!models ? (
        <Spinner />
      ) : !list.length ? (
        <div className="muted">No models. Add a provider in Settings → Providers.</div>
      ) : (
        <div className="col" style={{ gap: 2 }}>
          {list.map((m) => (
            <button
              key={`${m.provider}/${m.id}`}
              className="menu-item"
              onClick={() => {
                void call("session:setModel", { sessionId, provider: m.provider, modelId: m.id }, "Could not switch model");
                onClose();
              }}
            >
              <span className="grow ellipsis">
                <b>{m.name ?? m.id}</b> <span className="muted">{m.provider}</span>
                <small className="muted" style={{ display: "block", whiteSpace: "normal" }}>
                  Configured {m.reasoning ? " · Reasoning" : ""}
                  {m.input?.includes("image") ? " · Vision" : ""}
                  {m.contextWindow ? " · " + formatTokens(m.contextWindow) + " context" : ""}
                </small>
              </span>
              {m.contextWindow && <span className="muted">{formatTokens(m.contextWindow)} ctx</span>}
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

const extensionState = (e: SessionEntry) => e.type === "custom" && !!e.customType && e.customType !== "pico.history-trim";

/** Show only the entry type, timestamp and optional on/off flag. The extension's
 * private payload and hidden model messages stay out of the conversation UI. */
function stateLabel(entry: SessionEntry): string {
  const enabled = entry.data && typeof entry.data === "object" && "enabled" in entry.data ? entry.data.enabled : undefined;
  const flag = typeof enabled === "boolean" ? (enabled ? " · On" : " · Off") : "";
  const date = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
  return `${entry.customType}${flag}${Number.isFinite(date) ? " · " + new Date(date).toLocaleString() : ""}`;
}

/** Session tree: every branch with its user prompts; click to switch the active branch. */
export function TreeModal({ sessionId, onClose, onSwitch }: { sessionId: string; onClose: () => void; onSwitch: (entryId: string) => void }) {
  const chat = useChatSession(sessionId);
  const [showStates, setShowStates] = useState(false);
  const rows = useMemo(() => {
    if (!chat) return [];
    const idx = buildIndex(chat.entries);
    // Same active path as the chat (explicit null leaf = before the first message; cycle-safe).
    const onPath = new Set(activePath(idx, chat.live.leafId, chat.entries).map((e) => e.id));
    const out: { id: string; depth: number; label: string; role: string; active: boolean }[] = [];
    // Iterative pre-order walk (long sessions are deep linear chains; recursion could overflow).
    const stack: { id: string; depth: number; branchy: boolean }[] = [];
    const push = (parent: string | null, depth: number) => {
      const kids = idx.children.get(parent) ?? [];
      for (let i = kids.length - 1; i >= 0; i--) stack.push({ id: kids[i]!, depth, branchy: kids.length > 1 });
    };
    push(null, 0);
    const seen = new Set<string>();
    while (stack.length) {
      const { id, depth, branchy } = stack.pop()!;
      const e = idx.byId.get(id);
      if (!e || seen.has(id)) continue;
      seen.add(id);
      const state = showStates && extensionState(e);
      const role = state ? "state" : (e.message?.role ?? e.type);
      const show = state || role === "user" || role === "assistant" || e.type === "compaction" || e.type === "branch_summary";
      if (show) {
        const text = state ? stateLabel(e) : e.message ? textOf(e.message.content) : (e.summary ?? e.type);
        out.push({
          id,
          depth,
          label: text.replace(/\s+/g, " ").slice(0, 120) || (role === "assistant" ? "(tool calls)" : role),
          role,
          active: onPath.has(id),
        });
      }
      push(id, depth + (branchy || show ? (show ? 1 : 0) : 0));
    }
    return out;
  }, [chat, showStates]);
  return (
    <Modal title="Session tree" icon={<ListTree size={18} />} onClose={onClose} wide>
      <p className="muted" style={{ marginTop: 0 }}>
        Highlighted entries are on the active branch. Pick any message to continue from there — nothing is deleted.
      </p>
      {chat?.entries.some(extensionState) && (
        <div className="row" style={{ marginBottom: 10 }}>
          <Toggle label="Show extension states" on={showStates} onChange={setShowStates} />
          <span>Show extension states</span>
        </div>
      )}
      {showStates && <p className="muted">Selecting a state returns to that point in the conversation. Extensions may update their files to match.</p>}
      <div className="tree">
        {rows.map((r) => (
          <button
            key={r.id}
            className={`tree-row${r.active ? " active" : ""}`}
            style={{ paddingLeft: 10 + Math.min(r.depth, 24) * 10 }}
            onClick={() => {
              onSwitch(r.id);
              onClose();
            }}
          >
            <span className={`tree-role ${r.role}`}>{r.role === "user" ? "you" : r.role === "assistant" ? "pi" : r.role}</span>
            <span className="ellipsis grow">{r.label}</span>
            {r.active && <GitBranch size={13} />}
          </button>
        ))}
        {!rows.length && <div className="muted">No messages yet.</div>}
      </div>
    </Modal>
  );
}

export function ForkModal({ sessionId, onClose, onFork }: { sessionId: string; onClose: () => void; onFork: (entryId: string, text: string) => void }) {
  const chat = useChatSession(sessionId);
  const users = (chat?.entries ?? []).filter((e) => e.message?.role === "user");
  return (
    <Modal title="Fork from a message" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>
        Creates a new session containing everything before the chosen prompt (plus a copy of the current workspace). The prompt is put into the composer.
      </p>
      <div className="col" style={{ gap: 2 }}>
        {users
          .slice()
          .reverse()
          .map((e) => {
            const text = textOf(e.message?.content);
            return (
              <button
                key={e.id}
                className="menu-item"
                onClick={() => {
                  onFork(e.id, text);
                  onClose();
                }}
              >
                <span className="ellipsis">{text || "(empty)"}</span>
              </button>
            );
          })}
        {!users.length && <div className="muted">No prompts yet.</div>}
      </div>
    </Modal>
  );
}

export function SessionInfoModal({ session, onClose }: { session: SessionSummary; onClose: () => void }) {
  const chat = useChatSession(session.id);
  const [fresh, setFresh] = useState<Partial<NonNullable<typeof chat>["live"]>>({});
  useEffect(() => {
    // Query once per open (the response also updates the live state, so don't depend on it).
    void invoke("session:stats", { sessionId: session.id })
      .then(setFresh)
      .catch(() => undefined);
  }, [session.id]);
  const stats = chat ? { ...chat.live, ...fresh } : undefined;
  const entries = chat?.entries ?? [];
  const count = (role: string) => entries.filter((e) => e.message?.role === role).length;
  const totals = aggregate(chat?.metrics ?? []);
  const recorded = totals.turns > totals.unpriced;
  const rows: [string, string][] = [
    ["Session id", session.id],
    ["Runtime", session.runtime],
    ["Transcript", chat?.activeTranscript ?? "–"],
    ["Model", stats?.model ? `${stats.model.provider}/${stats.model.id}` : (session.model ?? "–")],
    ["Thinking", stats?.thinkingLevel ?? "–"],
    ["Messages", `${count("user")} user · ${count("assistant")} assistant · ${count("toolResult")} tool results`],
    [
      "Tokens",
      stats?.tokens
        ? `${formatTokens(stats.tokens.input)} in · ${formatTokens(stats.tokens.output)} out · ${formatTokens(stats.tokens.cacheRead)} cache read`
        : "–",
    ],
    [
      recorded ? "Recorded cost" : "Cost",
      recorded ? formatCost(totals.cost) + (totals.unpriced ? " (partial)" : "") : stats?.cost != null ? formatCost(stats.cost) : "–",
    ],
    [
      "Context",
      stats?.contextUsage?.tokens != null && stats.contextUsage.percent != null
        ? `${formatTokens(stats.contextUsage.tokens ?? 0)} / ${formatTokens(stats.contextUsage.contextWindow)} (${Math.round(stats.contextUsage.percent ?? 0)}%)`
        : "–",
    ],
    ["Created", new Date(session.createdAt).toLocaleString()],
  ];
  return (
    <Modal title="Session info" onClose={onClose}>
      <table className="table">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td className="muted" style={{ width: 130 }}>
                {k}
              </td>
              <td className="mono" style={{ overflowWrap: "anywhere" }}>
                {v}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

export const HOTKEYS: [string, string][] = [
  ["Enter", "Send with preferred delivery"],
  ["Alt+Enter", "Use alternate delivery while working"],
  ["Shift+Enter", "New line"],
  ["Esc", "Interrupt the agent (queued messages return to the composer)"],
  ["Esc Esc", "Open the session tree (empty composer)"],
  ["↑ / ↓", "Prompt history (empty composer)"],
  ["Ctrl+P", "Cycle model"],
  ["Shift+Tab", "Cycle thinking level"],
  ["F6", "Move from the composer to the session tabs"],
  ["/", "Commands, prompt templates and skills"],
  ["@", "Mention a file"],
  ["!cmd / !!cmd", "Run a shell command (!! keeps output out of the context)"],
  ["Ctrl+Shift+F", "Search prompts in this conversation"],
  ["Alt+↑ / ↓", "Jump to previous or next prompt"],
  ["Ctrl+Shift+R", "Reopen the window without stopping agents"],
];

export function HotkeysModal({ onClose }: { onClose: () => void }) {
  const settings = useSettings();
  const keys = commandIds.map((id) => [binding(id, settings?.bindings), commands[id][0]]).filter(([k]) => k);
  return (
    <Modal title="Keyboard shortcuts" icon={<Keyboard size={18} />} onClose={onClose}>
      <table className="table">
        <tbody>
          {[...keys, ...HOTKEYS].map(([k, v]) => (
            <tr key={k}>
              <td style={{ width: 170 }}>
                <kbd>{k}</kbd>
              </td>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

export function ChangelogModal({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    void invoke("runtime:changelog", undefined)
      .then((t) => setText(t.slice(0, 60_000)))
      .catch(() => setText(""));
  }, []);
  return (
    <Modal title="pi changelog" icon={<ScrollText size={18} />} onClose={onClose} wide>
      {text == null ? <Spinner /> : text ? <Markdown text={text} /> : <div className="muted">No changelog available.</div>}
    </Modal>
  );
}

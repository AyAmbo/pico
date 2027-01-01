import { useId, useMemo, useState } from "react";
import { AlertTriangle, Info, ListPlus, ShieldQuestion, X, XCircle } from "lucide-react";
import type { ExtensionUiRequest, ExtensionUiResponse, SessionSummary } from "@shared/types";
import { estimateTtft, fitReadTps, ttftModel } from "@shared/metrics";
import { formatCost, formatDuration, formatRate, formatTokens } from "@shared/format";
import { Modal } from "../../components/primitives";
import { call, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { AutomaticCompaction } from "../settings/AutomaticCompaction";
import type { ChatSession } from "../../stores/chat";
import { useChat } from "../../stores/chat";
import { useCollaboration, refreshCollaboration } from "../../stores/collaboration";
import type { DeliveryChange, IncomingMessage } from "@shared/collaboration";

export const APPROVAL_MARKER = "pico:approval ";

function respond(sessionId: string, requestId: string, response: ExtensionUiResponse) {
  void call("session:uiResponse", { sessionId, requestId, response }, "Could not send the answer");
}

export function ApprovalCard({ sessionId, req }: { sessionId: string; req: Extract<ExtensionUiRequest, { method: "select" }> }) {
  const info = useMemo(() => {
    const fallback = { tool: "tool", summary: req.title, input: null as unknown };
    try {
      // The title comes from inside the container: accept only the expected shape.
      const v = JSON.parse(req.title.slice(APPROVAL_MARKER.length)) as unknown;
      if (!v || typeof v !== "object") return fallback;
      const o = v as Record<string, unknown>;
      return {
        tool: typeof o.tool === "string" ? o.tool : "tool",
        summary: typeof o.summary === "string" ? o.summary : "",
        input: o.input ?? null,
      };
    } catch {
      return fallback;
    }
  }, [req.title]);
  const descriptionId = useId();
  const scopeId = useId();
  const [details, setDetails] = useState(false);
  return (
    <div className="dock-card approval" role="alertdialog" aria-describedby={descriptionId + " " + scopeId} aria-label={`Allow ${info.tool}?`}>
      <div className="row">
        <ShieldQuestion size={18} className="approval-icon" />
        <div className="grow">
          <b>
            Allow <span className="mono">{info.tool}</span>?
          </b>
          <div id={descriptionId} className="approval-sum mono">
            {info.summary}
          </div>
        </div>
      </div>
      {details && <pre className="approval-json">{JSON.stringify(info.input, null, 2)}</pre>}
      <div className="row wrap" style={{ justifyContent: "flex-end" }}>
        <button className="btn xs ghost" autoFocus aria-expanded={details} onClick={() => setDetails(!details)}>
          {details ? "Hide details" : "Details"}
        </button>
        <span className="grow" />
        <button className="btn sm danger" onClick={() => respond(sessionId, req.id, { value: "Deny" })}>
          Deny
        </button>
        <button className="btn sm" onClick={() => respond(sessionId, req.id, { value: "Allow for this session" })}>
          Allow for session
        </button>
        <button className="btn sm primary" onClick={() => respond(sessionId, req.id, { value: "Allow once" })}>
          Allow once
        </button>
      </div>
      <div id={scopeId} className="muted small">
        “Allow for session” also approves future calls to this tool. Access rules still apply.
      </div>
    </div>
  );
}

export function ExtensionDialog({ sessionId, req }: { sessionId: string; req: ExtensionUiRequest }) {
  const [value, setValue] = useState(req.method === "editor" ? (req.prefill ?? "") : "");
  const picoRequest = req.id.startsWith("pico-");
  const cancel = () => respond(sessionId, req.id, { cancelled: true });
  return (
    <div className="dock-card dialog" role="dialog" aria-label={req.title}>
      <div className="row">
        <Info size={16} className="muted" />
        <b className="grow" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {req.title}
        </b>
        <button className="icon-btn sm" aria-label="Dismiss" onClick={cancel}>
          <X size={14} />
        </button>
      </div>
      {"message" in req && req.message && <div className="dialog-msg">{req.message}</div>}
      {req.method === "select" && (
        <div className="dialog-options">
          {req.options.map((o) => (
            <button key={o} className="btn sm" onClick={() => respond(sessionId, req.id, { value: o })}>
              {o}
            </button>
          ))}
        </div>
      )}
      {req.method === "confirm" && (
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="btn sm" autoFocus onClick={() => respond(sessionId, req.id, { confirmed: false })}>
            {picoRequest ? "Deny" : "No"}
          </button>
          <button className="btn sm primary" onClick={() => respond(sessionId, req.id, { confirmed: true })}>
            {picoRequest ? "Allow once" : "Yes"}
          </button>
        </div>
      )}
      {req.method === "input" && (
        <div className="row">
          <input
            className="input sm grow"
            autoFocus
            placeholder={req.placeholder}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && respond(sessionId, req.id, { value })}
          />
          <button className="btn sm primary" onClick={() => respond(sessionId, req.id, { value })}>
            Submit
          </button>
        </div>
      )}
      {req.method === "editor" && (
        <>
          <textarea className="textarea" rows={8} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="btn sm" onClick={cancel}>
              Cancel
            </button>
            <button className="btn sm primary" onClick={() => respond(sessionId, req.id, { value })}>
              Submit
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function AgentMessageChip({ item, profileId }: { item: IncomingMessage; profileId: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const steer = item.delivery === "steer";
  const label = item.reviewId ? "Review" : item.postponed ? "Postponed" : steer ? "Steer" : "Follow-up";
  const change = async (change: DeliveryChange) => {
    if (busy) return;
    setBusy(true);
    await call("pico:delivery", { profileId, sessionId: item.to, deliveryId: item.deliveryId, change }, "Could not change delivery");
    refreshCollaboration();
    setOpen(false);
    setBusy(false);
  };
  return (
    <>
      <button
        className={"queue-chip agent-chip" + (item.reviewId || steer ? "" : " follow")}
        onClick={() => setOpen(true)}
        title={item.status + " · Manage message"}
        aria-label={label + " from " + item.sender}
      >
        {item.reviewId ? <ShieldQuestion size={13} /> : <ListPlus size={13} />}
        <span>{label}</span>
        <b className="ellipsis">{item.sender}</b>
        <span className="ellipsis">{item.message}</span>
      </button>
      {open && (
        <Modal title="Incoming agent message" onClose={() => setOpen(false)}>
          <div className="agent-notice">
            <div className="row wrap">
              <strong>From {item.sender}</strong>
              <span className="muted">{item.status}</span>
            </div>
            <div className="agent-text" data-initial-focus tabIndex={0}>
              {item.message}
            </div>
            {item.reviewId && (
              <div className="banner warn">
                Access changed after this message was sent. Review the text and the recipient’s current permissions before approving it once.
              </div>
            )}
            <div className="muted">
              {item.postponed
                ? "This message will wait until you resume delivery."
                : steer
                  ? "Steering reaches the next model step after current tools finish."
                  : "A follow-up starts a new turn after the current run finishes."}
            </div>
            <div className="row wrap">
              <button className="btn sm" disabled={busy} onClick={() => void change({ action: "cancel" })}>
                Cancel message
              </button>
              <button className="btn sm" disabled={busy} onClick={() => void change({ action: item.postponed ? "resume" : "postpone" })}>
                {item.postponed ? "Resume delivery" : "Postpone"}
              </button>
              {!item.postponed && (
                <button className="btn sm" disabled={busy} onClick={() => void change({ action: steer ? "followUp" : "steer" })}>
                  {steer ? "Make follow-up" : "Steer"}
                </button>
              )}
              {item.reviewId && (
                <button className="btn sm primary" disabled={busy} onClick={() => void change({ action: "approve", reviewId: item.reviewId! })}>
                  Approve once
                </button>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

export function QueueChips({ sessionId, chat, onEdit }: { sessionId: string; chat: ChatSession; onEdit: () => void }) {
  const { steeringQueue, followUpQueue, queueIds } = chat.live;
  const profile = useCollaboration((s) => s.data);
  const incoming = profile?.inbox.filter((m) => m.to === sessionId) ?? [];
  const [item, select] = useState<{ key: string; previous: string; text: string }>();
  const [error, setError] = useState(""),
    [busy, wait] = useState(false);
  const save = async (text: string | null) => {
    if (!item || busy) return;
    wait(true);
    try {
      await invoke("session:queueItem", { sessionId, key: item.key, previous: item.previous, text });
      select(undefined);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      wait(false);
    }
  };
  if (!item && !incoming.length && !steeringQueue.length && !followUpQueue.length) return null;
  return (
    <div className="queue">
      {profile && incoming.map((m) => <AgentMessageChip key={m.deliveryId + (m.reviewId ?? "")} item={m} profileId={profile.profileId} />)}
      {steeringQueue.length + followUpQueue.length > 0 && (
        <button className="btn xs" onClick={onEdit} title="Take your own queued messages back into the composer">
          Edit queue
        </button>
      )}
      {(["steering", "followUp"] as const).flatMap((name) =>
        (name === "steering" ? steeringQueue : followUpQueue).map((text, i) => {
          const key = queueIds?.[name]?.[i];
          return (
            <button
              key={key ?? name + i}
              disabled={!key}
              className={"queue-chip" + (name === "followUp" ? " follow" : "")}
              title={key ? "Edit or remove queued message" : "Individual edits unavailable in this pi queue"}
              onClick={() => {
                setError("");
                select({ key: key!, previous: text, text });
              }}
            >
              <ListPlus size={12} />
              {name === "steering" ? "steer" : "follow-up"}: <span className="ellipsis">{text}</span>
            </button>
          );
        }),
      )}
      {item && (
        <Modal
          title="Queued message"
          onClose={() => select(undefined)}
          footer={
            <>
              <button className="btn" disabled={busy} onClick={() => void save(null)}>
                Remove message
              </button>
              <button className="btn primary" disabled={busy || !item.text.trim()} onClick={() => void save(item.text)}>
                Save changes
              </button>
            </>
          }
        >
          <p>The queue keeps running. Editing changes only this text and keeps any attached images.</p>
          <textarea
            data-initial-focus
            aria-label="Queued text"
            className="input"
            rows={6}
            style={{ width: "100%" }}
            value={item.text}
            onChange={(e) => select({ ...item, text: e.target.value })}
          />
          {error && <div role="alert">{error}</div>}
        </Modal>
      )}
    </div>
  );
}

export function Notices({ sessionId, chat }: { sessionId: string; chat: ChatSession }) {
  const dismiss = useChat((c) => c.dismissNotice);
  const visible = chat.notices.filter((n) => n.level !== "info" || Date.now() - n.at < 15_000).slice(-3);
  if (!visible.length) return null;
  return (
    <div className="notices">
      {visible.map((n) => (
        <div key={n.id} className={`notice ${n.level}`}>
          {n.level === "error" ? <XCircle size={14} /> : n.level === "warning" ? <AlertTriangle size={14} /> : <Info size={14} />}
          <span className="grow">{n.message}</span>
          <button className="icon-btn sm" aria-label="Dismiss" onClick={() => dismiss(sessionId, n.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Widgets({ chat, placement }: { chat: ChatSession; placement: "aboveEditor" | "belowEditor" }) {
  const widgets = Object.entries(chat.live.widgets).filter(([, w]) => w.placement === placement);
  if (!widgets.length) return null;
  return (
    <div className="widgets">
      {widgets.map(([k, w]) => (
        <pre key={k} className="widget">
          {w.lines.join("\n")}
        </pre>
      ))}
    </div>
  );
}

export function StatusBar({ chat, session, fit }: { chat: ChatSession; session: SessionSummary; fit: ReturnType<typeof ttftModel> }) {
  const [contextOpen, setContextOpen] = useState(false);
  const profile = useApp((s) => s.state?.activeProfile);
  // metrics = all answers of the profile, so the estimate also works in a fresh session.
  const live = chat.live;
  const ctx = live.contextUsage;
  const pct = ctx?.percent ?? null;
  const usage = ctx && `${ctx.tokens == null ? "–" : ctx.tokens.toLocaleString()} of ${ctx.contextWindow.toLocaleString()} context tokens`;
  const est = ctx?.tokens != null ? estimateTtft(fit, ctx.tokens) : null;
  const status = Object.entries(live.statusEntries);
  return (
    <div className="status-bar">
      {ctx && (
        <button
          className="ctx"
          title={`${usage} · Open compaction settings`}
          aria-label={`Context usage and compaction settings, ${usage}`}
          onClick={() => setContextOpen(true)}
        >
          <span className="ctx-bar">
            <span style={{ width: `${Math.min(100, pct ?? 0)}%` }} className={pct != null && pct > 80 ? "hot" : undefined} />
          </span>
          {pct != null ? `${Math.round(pct)}%` : "–"} ctx
        </button>
      )}
      {contextOpen && profile && ctx && (
        <Modal title="Context usage" onClose={() => setContextOpen(false)}>
          <p>
            {usage}
            {live.autoCompactionEnabled != null && ` · Currently ${live.autoCompactionEnabled ? "on" : "off"} in this session`}
          </p>
          <AutomaticCompaction
            key={profile.id}
            profileId={profile.id}
            name={profile.name}
            contextWindow={ctx.contextWindow}
            onSaved={() => setContextOpen(false)}
          />
        </Modal>
      )}
      {live.tokens && (
        <span title="Session tokens (in / out)">
          {formatTokens(live.tokens.input + live.tokens.cacheRead)} / {formatTokens(live.tokens.output)} tok
        </span>
      )}
      {live.cost != null && live.cost > 0 && <span title="Session cost">{formatCost(live.cost)}</span>}
      {est != null && (
        <span
          title={`Estimated time to first token for the current context, from this model's TTFT-vs-input fit over ${fit?.n} answers${fitReadTps(fit) != null ? ` (reads ≈ ${formatRate(fitReadTps(fit))})` : ""}`}
        >
          est. TTFT ≈ {formatDuration(est)}
          {fitReadTps(fit) != null && <> · read ≈ {formatRate(fitReadTps(fit))}</>}
        </span>
      )}
      {live.isCompacting && !live.clock && <span className="accent-text">compacting…</span>}
      <span className="grow" />
      {status.map(([k, v]) => (
        <span key={k} className="ext-status ellipsis" title={k}>
          {v}
        </span>
      ))}
      {session.runtime === "container" ? null : <span className="warn-text">host</span>}
    </div>
  );
}

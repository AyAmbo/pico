import { create } from "zustand";
import { FileLinks } from "../files/FileLink";
import { createPortal } from "react-dom";
import { useApp } from "../../stores/app";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity as Pulse, ArrowUp, Bell, CornerDownLeft, GitFork, MessagesSquare, Plus, Square, Trash2, X } from "lucide-react";
import { effectivePico, type Activity, type SideChat as Thread, type SideAction, type SideProgress, type Watch } from "@shared/collaboration";
import { formatBytes, formatCost, formatTokens } from "@shared/format";
import type { PiModel, SessionSummary } from "@shared/types";
import { call, invoke } from "../../lib/api";
import { useCollaboration } from "../../stores/collaboration";
import { useChat } from "../../stores/chat";
import { canStartPi } from "../../lib/session-setup";
import { useUi } from "../../stores/ui";
import { containOverlayTab, Spinner } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { Markdown, CopyButton } from "../chat/Markdown";
import type { SideOpen } from "./side";
import "./side.css";

function duration(at?: number) {
  if (!at) return "—";
  const s = Math.max(0, Math.floor((Date.now() - at) / 1000));
  return s >= 60 ? Math.floor(s / 60) + "m " + (s % 60) + "s" : s + "s";
}
function Diagnostics({ info, watch, open }: { open: boolean; info?: Activity; watch: (v?: Watch) => void }) {
  if (!info) return <Spinner />;
  const t = info.tools[0],
    traffic = info.traffic;
  const title =
    info.waiting ||
    info.retry ||
    (info.isCompacting
      ? "Compacting context"
      : t
        ? t.name + " · " + duration(t.startedAt)
        : info.status === "running"
          ? "Model request in progress"
          : info.status);
  return (
    <details className="side-stats" open={open}>
      <summary>
        <Pulse size={14} className="side-accent" /> Live activity · <b>{title}</b>
      </summary>
      {t && (
        <p>
          {t.updatedAt ? "Output " + duration(t.updatedAt) + " ago" : "No partial output yet"}
          {info.tools.length > 1 && " · " + info.tools.length + " tools"}
        </p>
      )}
      {info.status === "running" && !t && <p>{info.lastToken ? "Last token " + duration(info.lastToken) + " ago" : "Waiting for first token"}</p>}
      {info.hold && (
        <p>
          Idle stop suspended until {new Date(info.hold.until).toLocaleTimeString()}
          {info.hold.pid && " or until PID " + info.hold.pid + " exits"}.
        </p>
      )}
      {info.lastError && <p>{info.lastError}</p>}

      {info.streamingText && <pre>{info.streamingText}</pre>}
      {info.tools.map((t) => (
        <div key={t.id}>
          <b>{t.name}</b> · {duration(t.startedAt)}
          <pre>{t.args}</pre>
          {t.partial && <pre>{t.partial}</pre>}
        </div>
      ))}
      <div>
        Last token · {duration(info.lastToken)}
        {info.lastToken && " ago"}
      </div>
      <div>
        Last output · {duration(info.lastOutput)}
        {info.lastOutput && " ago"}
      </div>
      {info.usage && (
        <div>
          CPU {info.usage.cpuPercent?.toFixed(1) ?? "—"}% · RAM {info.usage.memUsage}
        </div>
      )}
      {traffic && (
        <div>
          Received {formatBytes(traffic.received)} · Sent {formatBytes(traffic.sent)}
        </div>
      )}
      {info.processes && <pre>{info.processes}</pre>}
      <div className="row wrap side-watch">
        <Bell size={13} />
        {info.watch ? (
          <button className="btn xs" onClick={() => watch()}>
            Cancel {info.watch} alert
          </button>
        ) : (
          <>
            <button className="btn xs" onClick={() => watch("output")}>
              Notify on output
            </button>
            <button className="btn xs" onClick={() => watch("finish")}>
              On finish
            </button>
          </>
        )}
      </div>
    </details>
  );
}

type Dock = { session: SessionSummary; opening: SideOpen | null; close: () => void };
type Panel = { id: string; target: HTMLElement; opening: SideOpen | null; close: () => void };
type Job = "working" | "approval" | "done" | "failed";
export const useSideJobs = create<{ panel?: Panel; jobs: Record<string, Job>; resume?: string }>(() => ({ jobs: {} }));
function mark(id: string, state?: Job) {
  useSideJobs.setState((s) => {
    const jobs = { ...s.jobs };
    if (state) jobs[id] = state;
    else delete jobs[id];
    return { jobs };
  });
}
export function showJob(id: string) {
  const ui = useUi.getState();
  ui.navigate({ kind: "session", id });
  ui.setSessionTab(id, "chat");
  useSideJobs.setState({ resume: id });
}
// The request owner stays mounted when the session view is replaced.
export function SideChat({ session, opening, close }: Dock) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const target = slot.current!.parentElement!;
    useSideJobs.setState({ panel: { id: session.id, target, opening, close } });
    return () => useSideJobs.setState({ panel: undefined });
  }, [session.id, opening]);
  return <span hidden ref={slot} />;
}
export function SideHost() {
  const { panel, jobs } = useSideJobs();
  const sessions = useApp((s) => s.sessions);
  useEffect(
    () => () => {
      useSideJobs.setState({ jobs: {}, panel: undefined, resume: undefined });
    },
    [],
  );
  return (
    <div className="side-jobs">
      {sessions
        .filter((s) => s.id === panel?.id || jobs[s.id])
        .map((s) => (
          <ErrorBoundary key={s.id} label="side chat">
            <SideOwner session={s} panel={panel?.id === s.id ? panel : undefined} />
          </ErrorBoundary>
        ))}
    </div>
  );
}
const preferences = new Map<string, { text: string; model?: string; thinking: string; active?: string }>();
function SideOwner({ session, panel }: { session: SessionSummary; panel?: Panel }) {
  const opening = panel?.opening,
    close = () => panel?.close();
  const sessionId = session.id;
  const prefs = useCollaboration((x) => x.data);
  const profileId = prefs?.profileId;
  const scope = JSON.stringify([useApp((s) => s.state?.activeProfile?.id), sessionId]);
  const saved = preferences.get(scope);
  const [info, setInfo] = useState<Activity>();
  const [chats, setChats] = useState<Thread[]>([]);
  const [active, setActive] = useState<string | undefined>(saved?.active);
  const [model, choose] = useState<string | undefined>(saved?.model);
  const [mode, setMode] = useState<"ask" | "work" | "diagnostics">();
  const [copy, setCopy] = useState(false);
  const [trustSession, setTrust] = useState(false);
  const [thinking, setThinking] = useState(saved?.thinking ?? "");
  const [activity, setActivity] = useState("");
  const [partial, setPartial] = useState("");
  const [approval, setApproval] = useState<SideProgress["approval"]>();
  const [models, setModels] = useState<PiModel[]>([]);
  const [text, setText] = useState(saved?.text ?? "");
  useEffect(() => {
    preferences.set(scope, { text, model, thinking, active });
  }, [scope, text, model, thinking, active]);
  useEffect(() => {
    if (profileId) void invoke("session:draft", { profileId, sessionId, area: "side", dirty: !!text }).catch(() => undefined);
  }, [profileId, sessionId, !!text]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const request = useRef<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const history = useRef<HTMLSelectElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const opened = useRef<SideOpen | null>(null);
  const current = chats.find((t) => t.id === active);
  const pref = prefs ? effectivePico(prefs, sessionId).sideModel : "";
  const selected = model ?? (pref === "diagnostics" ? "" : pref);
  const intent = mode ?? (pref === "diagnostics" ? "diagnostics" : "ask");
  const privateCopy = current?.copy === true || (intent === "work" && copy);
  const reasoning = models.find((m) => m.provider + "/" + m.id === (selected || info?.model))?.reasoning;
  const act = (action: SideAction) => invoke("side:chat", { sessionId, profileId: profileId!, action });
  const ready = canStartPi(session) || (!session.archived && session.driver === "shared" && session.status !== "paused" && session.status !== "starting");
  const visible = !!opening;
  useEffect(
    () => () => {
      const id = request.current;
      if (profileId && id) {
        request.current = null;
        void act({ kind: "cancel", requestId: id }).catch(() => undefined);
      }
    },
    [sessionId, profileId],
  );
  useEffect(() => {
    const onProgress = (e: Event) => {
      const p = (e as CustomEvent<SideProgress>).detail;
      if (p.requestId !== request.current) return;
      if (p.activity) setActivity(p.activity);
      if (p.delta) setPartial((text) => (text + p.delta).slice(-64000));
      if (p.approval) setApproval(p.approval);
      else if (p.activity) setApproval(undefined);
    };
    window.addEventListener("pico-side-progress", onProgress);
    return () => window.removeEventListener("pico-side-progress", onProgress);
  }, []);
  const respond = async (allow: boolean) => {
    if (!approval || !request.current) return;
    const id = approval.id;
    setApproval(undefined);
    try {
      await act({ kind: "approve", requestId: request.current, id, allow });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const ask = async (question: string, id = active, purpose = intent) => {
    if (!question.trim() || request.current || !ready || purpose === "diagnostics") return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setActivity(session.driver === "none" ? "Starting pi…" : "Preparing side chat…");
    setPartial("");
    setApproval(undefined);
    setPending(question);
    setError("");
    setText("");
    try {
      const result = await act({ kind: "ask", id, requestId, text: question, model: selected, mode: purpose, thinking, copy: privateCopy, trustSession });
      if (request.current !== requestId) return;
      setChats(result.chats);
      setActive(result.id);
    } catch (e) {
      if (request.current === requestId) {
        setError((e as Error).message + (purpose === "work" ? " Check the files before retrying. Completed actions are kept." : ""));
        setText((draft) => [question, draft].filter(Boolean).join("\n\n"));
        if (privateCopy)
          void act({ kind: "list" })
            .then((r) => setChats(r.chats))
            .catch(() => undefined);
      }
    } finally {
      if (request.current === requestId) {
        request.current = null;
        setPending("");
      }
    }
  };
  useEffect(() => {
    if (!visible || !profileId) return;
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    void act({ kind: "list" })
      .then((r) => {
        if (alive && !request.current) setChats(r.chats);
      })
      .catch((e) => alive && setError(e.message));
    const refresh = async (sample: boolean) => {
      try {
        const a = await invoke("side:activity", { sessionId, sample });
        if (alive) setInfo(a);
      } catch {
        /* closed */
      }
      if (alive) timer = setTimeout(() => void refresh(!sample), 1200);
    };
    void refresh(false);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [visible, sessionId, profileId]);
  useEffect(() => {
    if (!visible || !ready) return;
    let alive = true;
    void invoke("session:models", { sessionId, approvedOnly: true })
      .then((m) => alive && setModels(m))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [ready, visible, sessionId, session.driver, session.model, JSON.stringify(session.modelAccess)]);
  useEffect(() => {
    if (!opening || opened.current === opening || !profileId) return;
    opened.current = opening;
    if (opening.text && (request.current || text.trim())) {
      setText((t) => [t, opening.text].filter(Boolean).join("\n\n"));
      setError("Question added to your side draft. Review it before sending.");
      return;
    }
    if (opening.text && !request.current) {
      setMode(intent === "diagnostics" ? intent : "ask");
      setCopy(false);
      setTrust(false);
      setActive(undefined);
      setText(opening.text);
      setError("");
      if (opening.submit && intent !== "diagnostics") void ask(opening.text, "", "ask");
    }
    if (opening.history && !request.current) {
      setCopy(false);
      setTrust(false);
      if (intent === "work") setMode("ask");
      void act({ kind: "list" })
        .then((r) => {
          if (opened.current !== opening || request.current) return;
          setChats(r.chats);
          setActive(r.chats[0]?.id);
          requestAnimationFrame(() => history.current?.focus());
        })
        .catch((e) => setError(e.message));
    } else requestAnimationFrame(() => input.current?.focus());
  }, [opening, profileId]);
  useEffect(() => {
    const el = scroll.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [current, pending, visible, partial, approval]);
  useEffect(() => {
    if (pending) mark(sessionId, approval ? "approval" : "working");
    else if (visible) mark(sessionId);
    else if (useSideJobs.getState().jobs[sessionId]) mark(sessionId, error ? "failed" : "done");
  }, [visible, !!pending, !!approval, !!error, sessionId]);
  const navigate = useUi.getState();
  const add = (answer: string) => {
    useChat.getState().appendToEditor(sessionId, answer);
    navigate.setViewMode(sessionId, "chat");
    navigate.focusComposer();
    if ((scroll.current?.closest(".session")?.clientWidth ?? 0) < 900) close();
  };
  const change = (id?: string) => {
    setActive(id || undefined);
    setCopy(false);
    setTrust(false);
    if (intent === "work") setMode("ask");
    setError("");
    input.current?.focus();
  };
  const stop = async () => {
    const id = request.current;
    if (!id) return;
    try {
      await act({ kind: "cancel", requestId: id });
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    if (request.current !== id) return;
    request.current = null;
    setText((draft) => [pending, draft].filter(Boolean).join("\n\n"));
    setApproval(undefined);
    setPending("");
    if (!visible) mark(sessionId);
  };
  const remove = async () => {
    if (
      !active ||
      !(await confirmDialog({
        title: "Delete side chat?",
        message: current?.copy ? "Also delete the private workspace and its files." : current?.title,
        danger: true,
        confirmLabel: "Delete",
      }))
    )
      return;
    const r = await call("side:chat", { sessionId, profileId: profileId!, action: { kind: "delete", id: active } });
    if (r) {
      setChats(r.chats);
      change();
    }
  };
  const promote = async () => {
    if (!active) return;
    const r = await call("side:chat", { sessionId, profileId: profileId!, action: { kind: "promote", id: active } });
    if (r?.promoted) navigate.navigate({ kind: "session", id: r.promoted });
  };
  if (!visible || !panel) {
    if (!useSideJobs.getState().jobs[sessionId] && !pending) return null;
    return (
      <div className="row side-job">
        <button className="btn sm grow" onClick={() => showJob(sessionId)}>
          <span className="ellipsis">Side chat · {session.title}</span>
          <b>{pending ? (approval ? "Needs input" : "Working") : error ? "Failed" : "Finished"}</b>
        </button>
        {pending ? (
          <button className="btn sm" onClick={() => void stop()}>
            Cancel side request
          </button>
        ) : (
          <button className="icon-btn sm" aria-label="Dismiss side status" onClick={() => mark(sessionId)}>
            <X size={14} />
          </button>
        )}
      </div>
    );
  }
  return createPortal(
    <aside
      aria-label="Side chat"
      className="side-chat"
      onKeyDown={(e) => {
        containOverlayTab(e);
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
      }}
    >
      <div className="side-title row wrap">
        <MessagesSquare size={17} className="side-accent" />
        <strong>Side chat</strong>
        <select
          className="select side-mode"
          aria-label="Side chat mode"
          disabled={!!pending}
          value={intent}
          onChange={(e) => {
            setMode(e.target.value as typeof intent);
            setTrust(false);
            setCopy(false);
          }}
        >
          <option value="diagnostics">Diagnostics</option>
          <option value="ask">Ask</option>
          <option value="work">Work</option>
        </select>
        <span className="grow" />
        <button className="icon-btn sm" aria-label="New side chat" disabled={!!pending} title="New side chat" onClick={() => change()}>
          <Plus size={16} />
        </button>
        <button className="icon-btn sm" aria-label="Close side chat" title="Close side chat" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {!!chats.length && (
        <div className="row side-history">
          <select
            ref={history}
            className="select grow"
            aria-label="Side chat history"
            disabled={!!pending}
            value={active ?? ""}
            onChange={(e) => change(e.target.value)}
          >
            <option value="">New side chat</option>
            {chats.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          {active && (
            <>
              <button
                className="icon-btn sm"
                title="Copy to a new container session"
                aria-label="Promote side chat"
                disabled={!!pending}
                onClick={() => void promote()}
              >
                <GitFork size={15} />
              </button>
              <button className="icon-btn sm" aria-label="Delete side chat" disabled={!!pending} onClick={() => void remove()}>
                <Trash2 size={15} />
              </button>
            </>
          )}
        </div>
      )}
      <div className="side-scroll" ref={scroll}>
        <Diagnostics
          open={intent === "diagnostics"}
          info={info}
          watch={(watch) => {
            void act({ kind: "watch", watch })
              .then(() => setInfo((x) => x && { ...x, watch }))
              .catch((e) => setError(e.message));
          }}
        />
        {(!current || intent === "diagnostics") && !pending && !error && (
          <div className="side-start">
            {intent === "diagnostics"
              ? "Live information only. No model requests."
              : intent === "work"
                ? "Run a separate task alongside pi. Work can edit files and run permitted container commands."
                : "Ask about the project or the main conversation. Ask reads permitted files. To search, enable ls, find or grep in Permissions."}
          </div>
        )}
        <FileLinks sessionId={privateCopy ? undefined : sessionId}>
          {current?.messages.map((m, i) =>
            m.role === "user" ? (
              <div key={i} className="side-user bubble">
                {m.text}
              </div>
            ) : (
              <div key={i} className="side-answer">
                {!!m.tools?.length && (
                  <details className="side-log">
                    <summary>
                      {m.tools.length} tool call{m.tools.length === 1 ? "" : "s"}
                    </summary>
                    {m.tools.map((tool, j) => (
                      <div key={j}>{tool}</div>
                    ))}
                  </details>
                )}
                <Markdown text={m.text} />
                <div className="side-cost">
                  {m.mode === "work" ? "Work · " : ""}
                  {m.model} · {formatTokens(m.tokens)} tokens · {formatCost(m.cost)}
                </div>
                <div className="row">
                  <button className="btn xs" onClick={() => add(m.text)}>
                    <CornerDownLeft size={13} /> Add to main draft
                  </button>
                  <CopyButton text={m.text} />
                </div>
              </div>
            ),
          )}
        </FileLinks>
        {pending && (
          <>
            <div className="side-user bubble">{pending}</div>
            {partial && <div className="side-partial">{partial}</div>}
            {approval ? (
              <div className="side-approve">
                <strong>Allow this side action?</strong>
                <pre>{approval.description}</pre>
                <div className="row">
                  <button className="btn sm" onClick={() => void respond(false)}>
                    Deny
                  </button>
                  <button className="btn sm primary" onClick={() => void respond(true)}>
                    Allow once
                  </button>
                </div>
              </div>
            ) : (
              <div className="row muted side-progress">
                <Spinner />
                {activity}
              </div>
            )}
          </>
        )}
        {error && (
          <div role="alert" className="banner warn">
            {error}
            {text && !pending && intent !== "diagnostics" && (
              <button className="btn xs" onClick={() => void ask(text)}>
                Retry
              </button>
            )}
          </div>
        )}
      </div>
      {intent !== "diagnostics" && (
        <div className="side-footer">
          <div className="side-models">
            <select className="select" aria-label="Side chat model" disabled={!!pending} value={selected} onChange={(e) => choose(e.target.value)}>
              <option value="">Same as parent</option>
              {selected && !models.some((m) => m.provider + "/" + m.id === selected) && <option value={selected}>{selected} · Unavailable</option>}
              {models.map((m) => (
                <option key={m.provider + "/" + m.id} value={m.provider + "/" + m.id}>
                  {m.provider}/{m.id}
                </option>
              ))}
              {session.runtime === "container" && session.modelAccess?.mode !== "all" && <option disabled>Manage in Permissions → Pi → Model access</option>}
            </select>
            <select
              disabled={!!pending || reasoning === false}
              className="select"
              aria-label="Side thinking level"
              title="Side thinking level"
              value={reasoning === false ? "" : thinking}
              onChange={(e) => setThinking(e.target.value)}
            >
              <option value="">Thinking off</option>
              {["minimal", "low", "medium", "high", "xhigh"].map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </div>
          {intent === "work" && (
            <details className="side-options">
              <summary>
                {privateCopy ? "Private copy" : "Shared workspace"} · {trustSession ? "Session rules" : "Confirm changes"}
              </summary>
              {!current?.copy && (
                <label>
                  <input type="checkbox" checked={copy} disabled={!!pending} onChange={(e) => setCopy(e.target.checked)} /> Use a private project copy
                </label>
              )}
              <label>
                <input type="checkbox" disabled={!!pending} checked={trustSession} onChange={(e) => setTrust(e.target.checked)} /> Use session rules without
                extra confirmations
              </label>
              <p>
                {privateCopy
                  ? "Files only. Promote this chat to keep working on its copy."
                  : session.runtime === "container"
                    ? "Edits and commands affect the main container."
                    : "Host sessions support file changes only."}
              </p>
            </details>
          )}
          {privateCopy && intent === "ask" && <p>Reading this chat’s private copy.</p>}
          {!ready && !pending ? (
            <p>{session.archived ? "Unarchive this session to ask a question." : "Start or resume pi to ask a question."}</p>
          ) : (
            <>
              {selected && selected !== info?.model && <p>Shares chat activity and project results.</p>}
              <div className="side-input">
                <textarea
                  maxLength={12000}
                  ref={input}
                  rows={2}
                  placeholder={intent === "work" ? "Give the side agent a task…" : "Ask a side question…"}
                  aria-label="Side question"
                  value={text}
                  disabled={!!pending}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void ask(text);
                    }
                  }}
                />
                {pending ? (
                  <button className="icon-btn" aria-label="Cancel side question" onClick={() => void stop()}>
                    <Square size={15} />
                  </button>
                ) : (
                  <button className="btn sm primary" aria-label="Ask side question" disabled={!text.trim()} onClick={() => void ask(text)}>
                    <ArrowUp size={16} />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </aside>,
    panel.target,
  );
}

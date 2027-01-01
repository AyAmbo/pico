import { useEffect, useState } from "react";
import { GitFork } from "lucide-react";
import type { AccessMode, FileRoot, PiModel, SessionSummary, TaskReport } from "@shared/types";
import { Modal, Segmented } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { useUi } from "../../stores/ui";
import { useApp } from "../../stores/app";
import { useChat } from "../../stores/chat";
import { call, copyText } from "../../lib/api";
import "./delegate.css";

export function Delegate({ source, onClose }: { source: SessionSummary; onClose: () => void }) {
  const sessions = useApp((s) => s.sessions);
  const sessionId = source.id;
  const [reports, setReports] = useState<TaskReport[]>([]);
  const [view, setView] = useState<"new" | "reports">("new");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState("");
  const [text, setText] = useState("");
  const [model, setModel] = useState("");
  const [thinking, setThinking] = useState("");
  const [instructions, setInstructions] = useState("");
  const [inherit, setInherit] = useState(false);
  const [archive, setArchive] = useState(false);
  const [copy, setCopy] = useState(false);
  const [permissions, setPermissions] = useState<Record<string, AccessMode | "">>({});
  const [roots, setRoots] = useState<FileRoot[]>([]);
  const [models, setModels] = useState<PiModel[]>([]);
  useEffect(() => {
    void call("files:roots", { sessionId }).then((r) => setRoots(r?.filter((f) => f.id !== "workspace" && !f.id.startsWith("shared-")) ?? []));
    void call("session:models", { sessionId }).then((r) => setModels(r ?? []));
  }, [sessionId]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      const rows = await call("tasks:list", { sessionId });
      if (!active || !rows) return;
      setReports(rows);
      if (view === "reports" && rows.some((r) => r.status === "running")) timer = setTimeout(() => void load(), 1500);
    }
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [sessionId, view]);
  const selected = models.find((m) => m.provider + "/" + m.id === model);
  async function start() {
    const folders = target
      ? []
      : roots.flatMap(({ id, hostPath }) => {
          const mode = permissions[id];
          return mode ? [{ id, hostPath, mode }] : [];
        });
    if (
      folders.length &&
      !(await confirmDialog({
        title: "Share linked folders?",
        message: folders.map((f) => f.hostPath + " · " + (f.mode === "rw" ? "Read and write" : "Read only")).join("\n"),
        confirmLabel: "Share & start",
      }))
    )
      return;
    setBusy(true);
    try {
      const task = await call(
        "tasks:start",
        {
          sessionId,
          target: target || undefined,
          text,
          folders,
          copyWorkspace: copy,
          archive,
          model: selected ? { provider: selected.provider, modelId: selected.id } : undefined,
          thinking: thinking || undefined,
          inheritInstructions: inherit,
          instructions,
        },
        "Could not delegate task",
      );
      if (task) {
        setText("");
        setView("reports");
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Delegate task"
      icon={<GitFork size={19} />}
      wide
      className="delegate"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Close
          </button>
          {view === "new" && (
            <button className="btn primary" disabled={!text.trim() || busy || source.archived} onClick={() => void start()}>
              {busy ? "Starting…" : "Start & delegate"}{" "}
            </button>
          )}
        </>
      }
    >
      <Segmented
        label="Tasks"
        value={view}
        options={[
          { value: "new", label: "New task" },
          { value: "reports", label: "Reports · " + reports.length },
        ]}
        onChange={setView}
      />
      {view === "new" ? (
        <>
          <label>
            Send to
            <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">New temporary session</option>
              {sessions
                .filter((s) => s.id !== sessionId && s.runtime === "container" && !s.archived)
                .map((s) => (
                  <option key={s.id} value={s.id} disabled={s.workInProgress || !["finished", "stopped", "idle", "interrupted"].includes(s.status)}>
                    {s.title} · {s.status}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Task
            <textarea
              data-initial-focus
              className="textarea"
              value={text}
              placeholder="What should this agent do and report back?"
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {target ? (
            <div className="muted">Uses the destination’s existing model, instructions, conversation and permissions. Only the task text is sent.</div>
          ) : (
            <>
              <div className="muted">
                Starts a separate container session with this session’s template, network and pi permissions. No chat history or linked folders are shared by
                default.
              </div>
              <div className="delegate-grid">
                <label>
                  Model
                  <select
                    className="select"
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value);
                      setThinking("");
                    }}
                  >
                    <option value="">Same as this session</option>
                    {models.map((m) => (
                      <option key={m.provider + "/" + m.id}>{m.provider + "/" + m.id}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Thinking
                  <select className="select" value={thinking} disabled={selected?.reasoning === false} onChange={(e) => setThinking(e.target.value)}>
                    <option value="">Automatic</option>
                    {["off", "minimal", "low", "medium", "high"].map((level) => (
                      <option key={level}>{level}</option>
                    ))}
                  </select>
                </label>
              </div>
              <details>
                <summary>Instructions and files</summary>
                <label className="row">
                  <input type="checkbox" checked={inherit} onChange={(e) => setInherit(e.target.checked)} />
                  Inherit this session’s instructions
                </label>
                <textarea
                  aria-label="Task instructions"
                  className="textarea"
                  value={instructions}
                  placeholder="Optional instructions for the temporary session"
                  onChange={(e) => setInstructions(e.target.value)}
                />
                <label className="row">
                  <input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} />
                  Copy /workspace privately (skips links, .git and caches)
                </label>
                {roots.map((r) => (
                  <label key={r.id} className="row">
                    <span className="grow">{r.label}</span>
                    <select
                      className="select"
                      value={permissions[r.id] ?? ""}
                      onChange={(e) => setPermissions({ ...permissions, [r.id]: e.target.value as AccessMode | "" })}
                    >
                      <option value="">Don’t share</option>
                      <option value="ro">Read only</option>
                      {r.mode === "rw" && <option value="rw">Read and write</option>}
                    </select>
                  </label>
                ))}
              </details>
              <label className="row">
                <input type="checkbox" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
                Archive after a successful report if idle. Keep files and history.
              </label>
            </>
          )}
          <span className="muted">Reports appear here. You choose whether to send them to the main conversation.</span>
        </>
      ) : reports.length === 0 ? (
        <p className="muted">No delegated tasks in this session.</p>
      ) : (
        reports.map((r) => {
          const worker = sessions.find((s) => s.id === r.target);
          return (
            <article key={r.id}>
              <div className="row">
                <strong className="grow">{r.title}</strong>
                <span>{r.status === "running" ? (worker?.status ?? "Starting") : r.status}</span>
              </div>
              <p className="muted">
                {worker?.title ?? "Session removed"} · {new Date(r.createdAt).toLocaleString()}
              </p>
              {r.result && (
                <details>
                  <summary>View report</summary>
                  <pre>{r.result}</pre>
                </details>
              )}
              <div className="row">
                {worker && (
                  <button
                    className="btn sm"
                    onClick={() => {
                      onClose();
                      useUi.getState().navigate({ kind: "session", id: r.target });
                    }}
                  >
                    Open session
                  </button>
                )}
                {r.result && (
                  <>
                    <button className="btn sm" onClick={() => void copyText(r.result!)}>
                      Copy
                    </button>
                    <button
                      className="btn sm"
                      onClick={() => {
                        useChat.getState().appendToEditor(sessionId, r.result!);
                        useUi.getState().setSessionTab(sessionId, "chat");
                        onClose();
                      }}
                    >
                      Add to draft
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })
      )}
    </Modal>
  );
}

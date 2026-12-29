import { ErrorBoundary } from "./components/ErrorBoundary";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, ChevronRight, Info, X, XCircle } from "lucide-react";
import { on, invoke, call } from "./lib/api";
import { newSession, useSetupCheck } from "./lib/session-setup";
import { applyTheme } from "./lib/theme";
import { refreshCollaboration } from "./stores/collaboration";
import { useApp } from "./stores/app";
import { useChat } from "./stores/chat";
import { useUi } from "./stores/ui";
import { DialogHost } from "./components/dialogs";
import { Spinner } from "./components/primitives";
import { Sidebar } from "./features/sidebar/Sidebar";
import { SessionView } from "./features/session/SessionView";
import { ContainersPage } from "./features/container/ContainersPage";
import { MetricsPage } from "./features/metrics/MetricsPage";
import { ExtensionsPage } from "./features/extensions/ExtensionsPage";
import { SettingsPage } from "./features/settings/SettingsPage";
import { ProfilesPage } from "./features/profiles/ProfilesPage";
import { Welcome } from "./features/welcome/Welcome";

function ContainerWarning({ names }: { names: string[] }) {
  const [checking, setChecking] = useState(false);
  const retry = async () => {
    setChecking(true);
    try {
      await call("app:refreshPodman", undefined, "Could not check previous containers");
    } finally {
      setChecking(false);
    }
  };
  return (
    <div className="banner warn container-warning" role="alert">
      <div className="grow">
        <strong>Container status unknown. </strong>
        {names.length ? (
          <details>
            <summary>
              Could not stop {names.length} previous {names.length === 1 ? "container" : "containers"}. View names
            </summary>
            {names.map((n) => (
              <div key={n}>{n}</div>
            ))}
          </details>
        ) : (
          "Pico could not check Podman. Previous containers may still be running."
        )}
      </div>
      <button className="btn sm" disabled={checking} onClick={() => void retry()}>
        {checking ? <Spinner /> : "Retry"}
      </button>
    </div>
  );
}

function Toasts() {
  // Native modal dialogs sit above all ordinary z-index layers. Follow the
  // active portal so errors stay visible and accessible while it is open.
  const [dialog, setDialog] = useState<HTMLDialogElement>();
  useEffect(() => {
    const update = () => setDialog(Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(-1));
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true });
    update();
    return () => observer.disconnect();
  }, []);
  const toasts = useUi((s) => s.toasts);
  const dismiss = useUi((s) => s.dismissToast);
  const navigate = useUi((s) => s.navigate);
  const messages = (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`toast ${t.kind}`}
          role={t.kind === "error" ? "alert" : undefined}
          onClick={() => !dialog && t.sessionId && navigate({ kind: "session", id: t.sessionId })}
          style={{ cursor: !dialog && t.sessionId ? "pointer" : undefined }}
        >
          <span className="t-icon">
            {t.kind === "error" ? (
              <XCircle size={18} />
            ) : t.kind === "warning" ? (
              <AlertTriangle size={18} />
            ) : t.kind === "success" ? (
              <CheckCircle2 size={18} />
            ) : (
              <Info size={18} />
            )}
          </span>
          <div className="grow">
            <div className="t-title">{t.title}</div>
            {t.message && <div className="t-msg">{t.message}</div>}
          </div>
          <button
            className="icon-btn sm"
            aria-label="Dismiss"
            onClick={(e) => {
              e.stopPropagation();
              dismiss(t.id);
            }}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
  return dialog ? createPortal(messages, dialog) : messages;
}

function Tasks() {
  const tasks = useUi((s) => s.tasks);
  const dismiss = useUi((s) => s.dismissTask);
  if (!tasks.length) return null;
  return (
    <div className="tasks" aria-label="Background tasks">
      {tasks.map((t) => (
        <div key={t.id} className="task">
          <div className="row">
            {t.state === "running" ? (
              <Spinner />
            ) : t.state === "done" ? (
              <CheckCircle2 size={16} color="var(--ok)" />
            ) : (
              <XCircle size={16} color="var(--danger)" />
            )}
            <details className="grow">
              <summary title={t.title}>
                <ChevronRight size={14} />
                <b className="ellipsis">{t.title}</b>
                {t.message && <span className="muted ellipsis">{t.message}</span>}
              </summary>
              <div className="task-details">{t.log && <pre>{t.log.split("\n").slice(-12).join("\n")}</pre>}</div>
            </details>
            {t.state !== "running" && (
              <button className="icon-btn sm" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                <X size={14} />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function Main() {
  const route = useUi((s) => s.route);
  if (route.kind === "session")
    return (
      <ErrorBoundary key={route.id} label="session" recoverWindow>
        <SessionView sessionId={route.id} reattaching={route.reattaching} />
      </ErrorBoundary>
    );
  if (route.kind === "page") {
    if (route.page === "containers") return <ContainersPage />;
    if (route.page === "metrics") return <MetricsPage />;
    if (route.page === "extensions") return <ExtensionsPage />;
    if (route.page === "settings") return <SettingsPage section={route.section} />;
    if (route.page === "profiles") return <ProfilesPage />;
  }
  return <Welcome />;
}

export function App() {
  useSetupCheck();
  const state = useApp((s) => s.state);
  const setState = useApp((s) => s.setState);
  const setSessions = useApp((s) => s.setSessions);
  const [startupFailed, setStartupFailed] = useState(false);

  useEffect(() => {
    let active = true;
    const start = async () => {
      await Promise.all([invoke("app:state", undefined).then(setState), invoke("sessions:list", undefined).then(setSessions)]);
      refreshCollaboration();
      if (!active) return;
      const resume = await invoke("app:uiReady", undefined);
      if (!active || !resume) return;
      const app = useApp.getState();
      const ui = useUi.getState();
      const session = app.sessions.find((s) => s.id === resume.sessionId);
      if (session && resume.profileId === app.state?.activeProfile?.id && ui.route.kind === "home") {
        ui.navigate({ kind: "session", id: session.id, reattaching: true });
      }
      ui.pushToast({ id: "window-recovered", kind: "info", title: "Window restored" });
    };
    void start().catch(() => {
      if (active) setStartupFailed(true);
    });
    const offs = [
      on("app:state", (s) => {
        // Sessions of another profile must not keep their chat state.
        if (useApp.getState().state?.activeProfile?.id !== s.activeProfile?.id) useChat.getState().reset();
        setState(s);
        refreshCollaboration();
        void invoke("sessions:list", undefined).then(setSessions);
      }),
      on("sessions:changed", (s) => {
        setSessions(s);
        refreshCollaboration();
      }),
      on("session:event", (e) => useChat.getState().applyEvent(e)),
      on("toast", (t) => useUi.getState().pushToast(t)),
      on("task:progress", (t) => useUi.getState().upsertTask(t)),
      on("menu:command", ({ command }) => {
        if (command.startsWith("open-session:")) useUi.getState().navigate({ kind: "session", id: command.slice(13) });
      }),
    ];
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const onScheme = () => {
      const s = useApp.getState().state;
      if (s?.settings.theme === "system") applyTheme(s.settings);
    };
    mq.addEventListener("change", onScheme);
    return () => {
      active = false;
      offs.forEach((o) => o());
      mq.removeEventListener("change", onScheme);
    };
  }, [setState, setSessions]);

  // Global shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || document.querySelector("dialog[open]")) return;
      const ui = useUi.getState();
      const app = useApp.getState();
      const k = e.key.toLowerCase();
      if (k === "n" && !e.shiftKey) {
        e.preventDefault();
        void newSession();
      } else if (k === "k") {
        e.preventDefault();
        if (app.state?.settings.sidebarCollapsed) void app.updateSettings({ sidebarCollapsed: false });
        ui.focusSearch();
      } else if (k === "b") {
        e.preventDefault();
        void app.updateSettings({ sidebarCollapsed: !app.state?.settings.sidebarCollapsed });
      } else if (k === ",") {
        e.preventDefault();
        ui.navigate({ kind: "page", page: "settings" });
      } else if (k === "=" || k === "+") {
        e.preventDefault();
        void app.updateSettings({ uiScale: Math.min(2, Math.round(((app.state?.settings.uiScale ?? 1) + 0.1) * 10) / 10) });
      } else if (k === "-") {
        e.preventDefault();
        void app.updateSettings({ uiScale: Math.max(0.75, Math.round(((app.state?.settings.uiScale ?? 1) - 0.1) * 10) / 10) });
      } else if (k === "0") {
        e.preventDefault();
        void app.updateSettings({ uiScale: 1 });
      } else if (k === "j" && ui.route.kind === "session") {
        e.preventDefault();
        const id = ui.route.id;
        ui.setSessionTab(id, "chat");
        ui.setViewMode(id, (ui.viewMode[id] ?? "chat") === "chat" ? "terminal" : "chat");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (startupFailed)
    return (
      <div className="empty" role="alert" style={{ height: "100vh" }}>
        <p>The window could not load your sessions.</p>
        <button className="btn" onClick={() => void invoke("app:recoverWindow", undefined)}>
          Reopen window
        </button>
      </div>
    );
  if (!state) {
    return (
      <div className="empty" style={{ height: "100vh" }} role="status">
        <Spinner /> Starting pico…
      </div>
    );
  }
  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        {state.unverifiedContainers && <ContainerWarning names={state.unverifiedContainers} />}
        <Main />
        <Tasks />
      </main>
      <Toasts />
      <DialogHost />
    </div>
  );
}

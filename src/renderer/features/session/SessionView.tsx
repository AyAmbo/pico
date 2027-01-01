import { Delegate } from "./Delegate";
import { Instructions } from "./Instructions";
import { useEffect, useState, useRef } from "react";
import { deferredTerminal } from "../terminal/deferredTerminal";
import {
  BarChart3,
  Box,
  Brain,
  ChevronDown,
  FolderOpen,
  FolderTree,
  GitFork,
  Layers,
  MessageSquare,
  Monitor,
  MoreHorizontal,
  Pause,
  Play,
  Power,
  RefreshCw,
  Shield,
  Square,
  SquareTerminal,
  Wifi,
} from "lucide-react";
import type { ContainerState, PiModel, SessionSummary } from "@shared/types";
import { isBusyStatus } from "@shared/turns";
import { call, invoke } from "../../lib/api";
import { canStartPi, chooseView } from "../../lib/session-setup";
import { useApp } from "../../stores/app";
import { useChat, useChatSession } from "../../stores/chat";
import { useUi, type SessionTab } from "../../stores/ui";
import { Menu, Segmented, Spinner, useMenu, type MenuItem } from "../../components/primitives";
import { StatusIcon, statusLabel } from "../../components/StatusIcon";
import { SidebarToggle, sessionMenuItems } from "../sidebar/Sidebar";
import { ApprovalCard, APPROVAL_MARKER, ExtensionDialog } from "../chat/Dock";
import { ChatView } from "../chat/ChatView";
import { FilesView } from "../files/FilesView";
import { AccessView } from "../access/AccessView";
import { PermissionsView } from "../permissions/PermissionsView";
import { ContainerView } from "../container/ContainerView";
import { SessionMetrics } from "../metrics/MetricsPage";
import { MessagesSquare } from "lucide-react";
import { FileDialog } from "../files/Review";
import { binding } from "@shared/appearance";
import { SideChat, useSideJobs } from "./SideChat";
import { inheritGroup } from "../../stores/collaboration";
import { openSide, type SideOpen } from "./side";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import "./session.css";

const TerminalView = deferredTerminal(async () => (await import("../terminal/TerminalView")).TerminalView);

const TABS: { id: SessionTab; label: string; icon: React.ReactNode }[] = [
  { id: "chat", label: "Conversation", icon: <MessageSquare size={14} /> },
  { id: "files", label: "Files", icon: <FolderTree size={14} /> },
  { id: "access", label: "Access", icon: <FolderOpen size={14} /> },
  { id: "permissions", label: "Permissions", icon: <Shield size={14} /> },
  { id: "container", label: "Container", icon: <Box size={14} /> },
  { id: "metrics", label: "Metrics", icon: <BarChart3 size={14} /> },
];

function ModelPicker({ s }: { s: SessionSummary }) {
  const chat = useChatSession(s.id);
  const menu = useMenu();
  const [models, setModels] = useState<PiModel[] | null>(null);
  const live = chat?.live;
  const model = live?.model;
  const levels = live?.availableThinkingLevels ?? [];
  const open = async (el: HTMLElement) => {
    menu.openAt(el);
    setModels(null);
    try {
      setModels(await invoke("session:models", { sessionId: s.id }));
    } catch {
      setModels([]);
    }
  };
  const items: MenuItem[] = [];
  if (levels.length > 1) {
    items.push({ label: "Thinking level", heading: true });
    for (const l of levels)
      items.push({
        label: `${l}${l === live?.thinkingLevel ? "  ✓" : ""}`,
        icon: <Brain size={14} />,
        onClick: () => void call("session:setThinking", { sessionId: s.id, level: l }, "Could not set thinking level"),
      });
    items.push({ separator: true, label: "" });
  }
  items.push({ label: "Model", heading: true });
  if (!models) items.push({ label: "Loading models…", disabled: true });
  else if (!models.length) items.push({ label: "No models available — add a provider in Settings", disabled: true });
  else if (menu.anchor)
    for (const m of models)
      items.push({
        label: `${m.provider}/${m.id}${model && m.id === model.id && m.provider === model.provider ? "  ✓" : ""}`,
        detail: [
          s.driver === "none" ? (m.discovered ? "Previously available" : "Configured · unverified") : "Available to pi",
          m.reasoning ? "Reasoning" : "",
          m.input?.includes("image") ? "Vision" : "",
          m.contextWindow ? m.contextWindow.toLocaleString() + " context" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        onClick: () => void call("session:setModel", { sessionId: s.id, provider: m.provider, modelId: m.id }, "Could not switch model"),
      });
  const label = model ? `${model.name ?? model.id}` : (s.model ?? "Model");
  return (
    <>
      <button
        className="model-pill"
        onClick={(e) => void open(e.currentTarget)}
        title={`${label}\nModel & thinking level (Ctrl+P cycles models, Shift+Tab cycles thinking)`}
        disabled={s.archived || s.status === "paused" || s.status === "starting" || s.status === "unknown"}
      >
        <span className="ellipsis">{label}</span>
        {live?.thinkingLevel && live.thinkingLevel !== "off" && <span className="model-think">{live.thinkingLevel}</span>}
        <ChevronDown size={13} />
      </button>
      {menu.anchor && <Menu anchor={menu.anchor} items={items} onClose={menu.close} align="end" />}
    </>
  );
}

export function SessionView({ sessionId, reattaching }: { sessionId: string; reattaching?: boolean }) {
  const s = useApp((st) => st.sessions.find((x) => x.id === sessionId));
  const state = useApp((st) => st.state);
  const tab = useUi((u) => u.sessionTab[sessionId] ?? "chat");
  const setTab = useUi((u) => u.setSessionTab);
  const mode = useUi((u) => u.viewMode[sessionId] ?? "chat");
  const navigate = useUi((u) => u.navigate);
  const load = useChat((c) => c.load);
  const chat = useChatSession(sessionId);
  const menu = useMenu();
  const [delegate, setDelegate] = useState(false);
  const [instructions, setInstructions] = useState(false);
  const [side, setSide] = useState<SideOpen | null>(null);
  const resume = useSideJobs((s) => s.resume);
  useEffect(() => {
    if (resume === sessionId) {
      setSide({ text: "", submit: false });
      useSideJobs.setState({ resume: undefined });
    }
  }, [resume, sessionId]);
  useEffect(() => {
    const show = (event: Event) => {
      setTab(sessionId, "chat");
      setSide((event as CustomEvent<SideOpen>).detail);
    };
    window.addEventListener("pico-side", show);
    return () => window.removeEventListener("pico-side", show);
  }, [sessionId, setTab]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [dismissedWake, setDismissedWake] = useState<string>();
  const [title, setTitle] = useState("");

  useEffect(() => {
    void load(sessionId).catch(() => undefined);
    return () => {
      void invoke("session:close", { sessionId }).catch(() => undefined);
    };
  }, [sessionId, load]);

  // Only the opt-in preference warms a session on arrival. Restoring a window
  // or pressing Stop in an open session must never cause a new launch.
  useEffect(() => {
    if (
      !reattaching &&
      state?.settings.sessionStartup === "on-open" &&
      state.runtime.activeVersion &&
      tab === "chat" &&
      s?.status === "stopped" &&
      canStartPi(s)
    ) {
      void invoke("session:start", { sessionId }).catch(() => undefined);
    }
    // New-session navigation may arrive before the list update. Start on its
    // first appearance only, so an explicit Stop stays stopped.
  }, [sessionId, s?.id]);

  const running = isBusyStatus(s?.status);
  // Stop also covers startup, compaction and `!` commands that run while the agent is idle.
  const stoppable =
    running || s?.status === "paused" || s?.status === "starting" || !!s?.shellActive || !!chat?.live.isCompacting || !!chat?.bash.some((b) => !b.done);
  const container = s?.runtime === "container";
  const stopNow = (wakeId?: string) => {
    // Queued messages come back into the composer instead of being lost.
    void call("session:abort", { sessionId, wakeId }, "Stop failed").then(
      (r) => r?.restored.length && useChat.getState().appendToEditor(sessionId, r.restored.join("\n")),
    );
  };
  // Esc anywhere in the session (any tab; not in a field, menu or dialog) interrupts whatever the
  // Stop button would: a run, a shell command, a compaction, a start.
  const stopRef = useRef(stopNow);
  stopRef.current = stopNow;
  useEffect(() => {
    if (!stoppable && !side) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (side && tab === "chat") {
        if (!t?.closest("[role=dialog],.menu")) {
          e.preventDefault();
          setSide(null);
        }
        return;
      }
      if (t?.closest("input, textarea, select, [role=dialog], .menu, .xterm")) return;
      stopRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stoppable, side, tab]);

  if (!s) {
    return (
      <div className="empty" style={{ flex: 1 }}>
        <Spinner />
      </div>
    );
  }

  const moreItems: MenuItem[] = [
    {
      label: "Fork into new session",
      icon: <GitFork size={15} />,
      onClick: async () => {
        const c = await call("session:clone", { sessionId }, "Fork failed");
        if (c) {
          await inheritGroup(sessionId, c);
          navigate({ kind: "session", id: c.id });
        }
      },
    },
    {
      label: "Reload extensions & skills",
      icon: <RefreshCw size={15} />,
      disabled: s.driver !== "shared",
      onClick: () => void call("session:reload", { sessionId }, "Reload failed"),
    },
    {
      label: "Compact context",
      icon: <Layers size={15} />,
      disabled: s.driver !== "shared" || running,
      onClick: () => void call("session:compact", { sessionId }, "Compaction failed"),
    },
    {
      label: "Restart pi",
      disabled: s.archived || !s.hostApproved || s.status === "unknown" || s.driver === "none",
      icon: <RefreshCw size={15} />,
      onClick: () => void call("session:restartRuntime", { sessionId }, "Restart failed"),
    },
    {
      label: container ? "Stop pi & container" : "Stop pi",
      icon: <Power size={15} />,
      disabled: s.status === "stopped" || (s.status === "unknown" && !s.statusDetail),
      onClick: () => void call("session:stop", { sessionId }, "Stop failed"),
    },
    { separator: true, label: "" },
    {
      label: "Delegate task & reports…",
      disabled: !container,
      icon: <GitFork size={15} />,
      onClick: () => setDelegate(true),
    },
    {
      label: "System instructions…",
      icon: <Brain size={15} />,
      onClick: () => setInstructions(true),
    },
    {
      label: "Side chat history…",
      icon: <MessagesSquare size={15} />,
      onClick: () => {
        setTab(sessionId, "chat");
        setSide({ text: "", submit: false, history: true });
      },
    },
    ...sessionMenuItems(s),
  ];

  const commitTitle = () => {
    setEditingTitle(false);
    if (title.trim() && title !== s.title) void call("session:update", { sessionId, patch: { title } }, "Rename failed");
  };

  return (
    <div
      className="session"
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && side && tab === "chat" && !e.nativeEvent.isComposing && !(e.target as HTMLElement).closest("[role=dialog],.menu,select")) {
          e.stopPropagation();
          e.preventDefault();
          setSide(null);
        }
      }}
    >
      <header className="s-head">
        <SidebarToggle />
        <StatusIcon status={s.status} unread={false} size={18} />
        <div className="s-head-title">
          {editingTitle ? (
            <input
              className="input sm title-input"
              autoFocus
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitTitle();
                if (e.key === "Escape") setEditingTitle(false);
              }}
              aria-label="Session title"
            />
          ) : (
            <h1
              className="ellipsis"
              title="Click to rename"
              onClick={() => {
                setTitle(s.title);
                setEditingTitle(true);
              }}
            >
              {s.title}
            </h1>
          )}
          <div className="s-head-sub">
            {(s.archived || !container || s.restarting || !["stopped", "starting", "paused", "unknown"].includes(s.status)) && (
              <span className={`status-text st-${s.status}`}>
                {s.archived ? "Archived" : s.restarting ? "Restarting" : s.shellActive ? "Running command" : statusLabel(s.status)}
              </span>
            )}
            {container ? (
              <ContainerBadges sessionId={sessionId} />
            ) : (
              <span className="s-head-badge" title="Runs directly on the host — no isolation">
                <Monitor size={12} />
                host
              </span>
            )}
          </div>
        </div>
        <div className="s-head-actions">
          <ModelPicker s={s} />
          <Segmented
            label="View"
            value={tab === "chat" ? mode : ("none" as "chat")}
            onChange={(v) => chooseView(sessionId, v)}
            options={[
              {
                value: "chat",
                label: (
                  <>
                    <MessageSquare size={14} /> <span className="hide-narrow">Chat</span>
                  </>
                ),
                title: "Chat view",
              },
              {
                value: "terminal",
                label: (
                  <>
                    <SquareTerminal size={14} /> <span className="hide-narrow">Terminal</span>
                  </>
                ),
                title: "Terminal view (" + binding("terminal", state?.settings.bindings) + ")",
              },
            ]}
          />
          <button
            className={"icon-btn side-open" + (side && tab === "chat" ? " active" : "")}
            title="Side chat and live activity"
            aria-label="Side chat"
            aria-expanded={!!side && tab === "chat"}
            onClick={() => (side && tab === "chat" ? setSide(null) : openSide())}
          >
            <MessagesSquare size={17} />
          </button>
          {s.archived ? (
            <button className="btn sm" onClick={() => void call("session:update", { sessionId, patch: { archived: false } })}>
              Unarchive
            </button>
          ) : canStartPi(s) ? (
            <button
              className="btn sm start-pi"
              disabled={!state?.runtime.activeVersion}
              title={container ? "Start pi and the container without sending a message" : "Start pi on the host"}
              onClick={() => void invoke("session:start", { sessionId }).catch(() => undefined)}
            >
              <Play size={14} /> Start
            </button>
          ) : s.status === "paused" ? (
            <button className="icon-btn" aria-label="Resume" title="Resume" onClick={() => void call("session:resume", { sessionId }, "Resume failed")}>
              <Play size={17} />
            </button>
          ) : (
            <button
              className="icon-btn"
              aria-label="Pause"
              title="Pause (freeze the agent)"
              disabled={s.driver === "none" || s.status === "unknown" || s.status === "starting"}
              onClick={() => void call("session:pause", { sessionId }, "Pause failed")}
            >
              <Pause size={17} />
            </button>
          )}
          {!canStartPi(s) && !s.archived && (
            <button
              className={`icon-btn stop-btn${stoppable ? " live" : ""}`}
              aria-label="Stop agent"
              title="Stop / interrupt (Esc)"
              disabled={!stoppable}
              onClick={() => stopNow()}
            >
              <Square size={15} />
            </button>
          )}
          <button className="icon-btn" aria-label="More actions" onClick={(e) => menu.openAt(e.currentTarget)}>
            <MoreHorizontal size={18} />
          </button>
          {menu.anchor && <Menu anchor={menu.anchor} items={moreItems} onClose={menu.close} align="end" />}
        </div>
      </header>
      <nav className="s-tabs tabs" aria-label="Session sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            aria-label={t.label}
            title={t.label}
            className={`tab${tab === t.id ? " on" : ""}`}
            onClick={() => setTab(sessionId, t.id)}
            aria-current={tab === t.id ? "page" : undefined}
          >
            {t.icon}
            <span className="tab-label">{t.label}</span>
            {t.id === "access" && s.pendingMountChange && <span className="tab-dot" title="Changes pending" />}
          </button>
        ))}
      </nav>
      {s.wakeIssue && s.wakeIssue.id !== dismissedWake && (
        <div className="banner warn" role="status" style={{ flexWrap: "wrap" }}>
          <span style={{ flex: "1 1 270px" }}>
            {s.wakeIssue.kind === "quiet"
              ? "Pi is responding, but there’s been no new output since wake. The model may still be working."
              : "Pi hasn’t answered a status check since wake."}
          </span>
          <button className="btn sm" onClick={() => setDismissedWake(s.wakeIssue?.id)}>
            Keep waiting
          </button>
          <button className="btn sm" onClick={() => s.wakeIssue && stopNow(s.wakeIssue.id)}>
            Stop turn
          </button>
        </div>
      )}
      {s.modelsRestartRequired && (
        <div className="banner warn">
          <span className="grow">models.json changed. Restart pi to apply the updated model settings.</span>
          <button
            className="btn sm"
            disabled={stoppable || s.status === "paused" || s.status === "starting"}
            onClick={() => void call("session:restartRuntime", { sessionId }, "Restart failed")}
          >
            Restart pi
          </button>
        </div>
      )}
      {delegate && <Delegate source={s} onClose={() => setDelegate(false)} />}
      {instructions && <Instructions sessionId={sessionId} onClose={() => setInstructions(false)} />}
      <FileDialog id={sessionId} />
      <div className="session-panes">
        <div className="s-body">
          {tab === "chat" && (mode === "chat" ? <ChatView session={s} /> : <TerminalView session={s} />)}
          {tab === "chat" && !!chat?.pendingUi.length && (
            <div className="session-requests" aria-label="Requests from pi">
              {chat.pendingUi.map((req) =>
                req.method === "select" && req.title.startsWith(APPROVAL_MARKER) ? (
                  <ApprovalCard key={req.id} sessionId={sessionId} req={req} />
                ) : (
                  <ExtensionDialog key={req.id} sessionId={sessionId} req={req} />
                ),
              )}
            </div>
          )}
          {tab === "files" && <FilesView session={s} />}
          {tab === "access" && <AccessView sessionId={sessionId} session={s} />}
          {tab === "permissions" && <PermissionsView sessionId={sessionId} />}
          {tab === "container" && <ContainerView session={s} />}
          {tab === "metrics" && <SessionMetrics sessionId={sessionId} />}
        </div>
        <ErrorBoundary label="side chat">
          <SideChat session={s} opening={tab === "chat" ? side : null} close={() => setSide(null)} />
        </ErrorBoundary>
      </div>
    </div>
  );
}

const NET_LABEL: Record<string, string> = { full: "internet", lan: "LAN only", "lan-allowlist": "LAN + allowlist", wireguard: "WireGuard" };
const CONTAINER_LABEL: Record<ContainerState | "starting", string> = {
  running: "Running",
  paused: "Paused",
  starting: "Starting…",
  missing: "No container",
  created: "Stopped",
  exited: "Stopped",
  unknown: "Unknown",
};

/** Show the actual container state and network policy, including any pending change. */
function ContainerBadges({ sessionId }: { sessionId: string }) {
  const [info, setInfo] = useState<{ state: ContainerState; applied: string | null; desired: string; dnsNotice?: string } | null>();
  const s = useApp((st) => st.sessions.find((x) => x.id === sessionId));
  useEffect(() => {
    let alive = true;
    const load = () =>
      void invoke("session:containerInfo", { sessionId })
        .then(
          (i) =>
            alive &&
            setInfo({
              state: i.state,
              applied: i.appliedNetwork,
              desired: i.effectiveConfig.network,
              dnsNotice: i.dnsStatus?.warning ?? (i.dnsStatus?.source === "fallback" ? "Using backup DNS" : undefined),
            }),
        )
        .catch(() => {
          if (alive) setInfo(null);
        });
    load();
    const t = setInterval(load, 4000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [sessionId, s?.containerOverride, s?.pendingMountChange, s?.status]);
  const current = info?.applied ?? info?.desired;
  const state = s?.status === "unknown" || s?.status === "paused" || (s?.status === "starting" && !s.restarting) ? s.status : info?.state;
  const label = state ? CONTAINER_LABEL[state] : info === undefined ? "Checking…" : "Unknown";
  // Only a network difference counts here (pending folder/credential changes are shown elsewhere).
  const changing = info?.applied != null && info.applied !== info.desired;
  return (
    <>
      <span
        className={`s-head-badge container-status ${state === "running" ? "ok" : state === "starting" ? "accent" : ""}`}
        title={state === "missing" ? "The container will be created when pi starts." : "Container status"}
      >
        <Box size={12} />
        {label}
      </span>
      {info && current && (
        <span
          className={`s-head-badge${current === "full" || current === "wireguard" ? "" : " ok"}${changing || info.dnsNotice ? " warn" : ""}`}
          title={
            changing ? `Container network: ${NET_LABEL[current]} — switching to ${NET_LABEL[info.desired]}` : (info.dnsNotice ?? "Container network policy")
          }
        >
          <Wifi size={12} /> {NET_LABEL[current] ?? current}
          {changing && <> → {NET_LABEL[info.desired]}</>}
        </span>
      )}
    </>
  );
}

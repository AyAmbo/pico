import { useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  BarChart3,
  Box,
  ChevronDown,
  ChevronRight,
  Copy,
  FileDown,
  Layers3,
  Monitor,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Puzzle,
  Search,
  Settings,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import type { SessionSummary } from "@shared/types";
import { isBusyStatus } from "@shared/turns";
import { relativeTime } from "@shared/format";
import { call, invoke } from "../../lib/api";
import { deleteViaTrash } from "../../lib/delete";
import { useApp } from "../../stores/app";
import { useUi } from "../../stores/ui";
import { containOverlayTab, Logo, Menu, useMenu, type MenuItem } from "../../components/primitives";
import { SetupCopy, useCopy } from "./SetupCopy";
import { useSideJobs } from "../session/SideChat";
import { openCommands } from "../settings/Commands";
import { Command } from "lucide-react";
import { binding } from "@shared/appearance";
import { StatusIcon, statusLabel } from "../../components/StatusIcon";
import { confirmDialog, promptDialog } from "../../components/dialogs";
import { TemplatePicker } from "../container/TemplateSettings";
import { newSession, useSessionAction } from "../../lib/session-setup";
import { sessionRef, groupFor } from "@shared/collaboration";
import { inheritGroup, useCollaboration, organize, SESSION_MIME, GROUP_MIME, changePico } from "../../stores/collaboration";
import { GroupRow, GroupDialog } from "./Groups";
import "./sidebar.css";

export async function renameSession(s: SessionSummary) {
  const title = await promptDialog({ title: "Rename session", defaultValue: s.title, confirmLabel: "Rename" });
  if (title?.trim()) await call("session:update", { sessionId: s.id, patch: { title } }, "Rename failed");
}

/** Switching profiles stops this profile's running sessions — ask first when any are busy. */
export async function switchProfile(id: string) {
  const sessions = await call("sessions:list", undefined, "Could not check active sessions");
  if (!sessions) return false;
  const busy = sessions.filter((s) => s.workInProgress);
  if (busy.length) {
    const ok = await confirmDialog({
      title: "Switch profile?",
      message: `Switching stops work in ${busy.length} active ${busy.length === 1 ? "session" : "sessions"}, including commands and side chats. Transcripts and workspaces are kept.`,
      confirmLabel: "Stop & switch",
      danger: true,
    });
    if (!ok) return false;
  }
  useUi.getState().navigate({ kind: "home" });
  return !!(await call("profiles:activate", { id }, "Could not switch profile"));
}

export async function deleteSession(s: SessionSummary) {
  const ok = await confirmDialog({
    title: "Delete session?",
    message: `"${s.title}" — its transcript, workspace files and container will be moved to the trash / removed.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  const ui = useUi.getState();
  if (ui.route.kind === "session" && ui.route.id === s.id) ui.navigate({ kind: "home" });
  await deleteViaTrash({ channel: "session:delete", payload: { sessionId: s.id } }, `“${s.title}”`);
}

export function sessionMenuItems(s: SessionSummary): MenuItem[] {
  const ui = useUi.getState();
  return [
    { label: "Copy session link", icon: <Copy size={15} />, onClick: () => void navigator.clipboard.writeText(sessionRef(s)) },
    { label: "New session like this…", icon: <Copy size={15} />, onClick: () => useCopy.setState({ source: s }) },
    { label: "Move to group…", icon: <Layers3 size={15} />, onClick: () => organize(s.id), disabled: s.archived },
    { label: "Rename…", icon: <Pencil size={15} />, onClick: () => void renameSession(s) },
    {
      label: s.pinned ? "Unpin" : "Pin to top",
      icon: s.pinned ? <PinOff size={15} /> : <Pin size={15} />,
      onClick: () => void call("session:update", { sessionId: s.id, patch: { pinned: !s.pinned } }),
      disabled: s.archived,
    },
    {
      label: "Duplicate (clone)",
      icon: <Copy size={15} />,
      onClick: async () => {
        const c = await call("session:clone", { sessionId: s.id }, "Clone failed");
        if (c) {
          await inheritGroup(s.id, c);
          ui.navigate({ kind: "session", id: c.id });
        }
      },
    },
    { label: "Export HTML…", icon: <FileDown size={15} />, onClick: () => void call("session:exportHtml", { sessionId: s.id }, "Export failed") },
    { label: "Export JSONL…", icon: <FileDown size={15} />, onClick: () => void call("session:exportJsonl", { sessionId: s.id }, "Export failed") },
    { separator: true, label: "" },
    {
      label: s.archived ? "Unarchive" : "Archive",
      icon: s.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />,
      onClick: () => void call("session:update", { sessionId: s.id, patch: { archived: !s.archived } }),
    },
    { label: "Delete…", icon: <Trash2 size={15} />, danger: true, onClick: () => void deleteSession(s) },
  ];
}

function SessionItem({ s, active, snippet }: { s: SessionSummary; active: boolean; snippet?: string }) {
  const navigate = useUi((x) => x.navigate);
  const menu = useMenu();
  const live = s.status === "unknown" || isBusyStatus(s.status) || s.status === "starting";
  return (
    <div
      className={`s-item${active ? " active" : ""}${s.unread ? " unread" : ""}`}
      data-session={s.id}
      draggable={!s.archived}
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, s.id);
        e.dataTransfer.setData("text/plain", sessionRef(s));
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu.openPoint(e.clientX, e.clientY);
      }}
      title={`${s.title} — ${statusLabel(s.status)}`}
    >
      <button className="s-open" aria-current={active ? "page" : undefined} onClick={() => navigate({ kind: "session", id: s.id })}>
        <span className="s-icon">
          <StatusIcon status={s.status} unread={s.unread} />
        </span>
        <span className="s-text">
          <span className="s-title ellipsis">{s.title}</span>
          <span className="s-meta ellipsis">
            {snippet ? (
              <span className="s-snippet">{snippet}</span>
            ) : (
              <>
                <span className={live ? "s-live" : undefined}>
                  {s.restarting ? "Restarting" : s.shellActive ? "Running command" : live ? statusLabel(s.status) : relativeTime(s.updatedAt)}
                </span>
                {s.runtime === "host" && (
                  <span className="s-badge" title="Runs on the host without a container">
                    <Monitor size={11} /> host
                  </span>
                )}
                {s.model && <span className="ellipsis"> · {s.model}</span>}
              </>
            )}
          </span>
        </span>
        {s.pinned && <Pin size={12} className="s-pin" aria-label="Pinned" />}
      </button>
      <button
        className="icon-btn sm s-more"
        aria-label="Session actions"
        aria-haspopup="menu"
        aria-expanded={!!menu.anchor}
        onClick={(e) => {
          e.stopPropagation();
          menu.openAt(e.currentTarget);
        }}
      >
        <MoreHorizontal size={15} />
      </button>
      {menu.anchor && <Menu anchor={menu.anchor} items={sessionMenuItems(s)} onClose={menu.close} align="end" />}
    </div>
  );
}

function ProfileSwitcher() {
  const state = useApp((s) => s.state);
  const navigate = useUi((s) => s.navigate);
  const menu = useMenu();
  const p = state?.activeProfile;
  if (!state) return null;
  const items: MenuItem[] = [
    { label: "Profiles", heading: true },
    ...state.profiles.map((x) => ({
      label: x.name + (x.id === p?.id ? "  ✓" : ""),
      icon: <span className="p-dot" style={{ background: x.color }} />,
      onClick: () => {
        if (x.id !== p?.id) void switchProfile(x.id);
      },
    })),
    { separator: true, label: "" },
    { label: "Manage profiles…", icon: <Users size={15} />, onClick: () => navigate({ kind: "page", page: "profiles" }) },
  ];
  return (
    <>
      <button className="profile-btn" title={p?.name ?? "Switch profile"} onClick={(e) => menu.openAt(e.currentTarget)} aria-label="Switch profile">
        <span className="p-avatar" style={{ background: p?.color ?? "var(--accent)" }}>
          {(p?.name ?? "?").slice(0, 1).toUpperCase()}
        </span>
        <span className="ellipsis grow">{p?.name ?? "No profile"}</span>
        <ChevronDown size={14} />
      </button>
      {menu.anchor && <Menu anchor={menu.anchor} items={items} onClose={menu.close} />}
    </>
  );
}

export function Sidebar() {
  const action = useSessionAction();
  const settings = useApp((s) => s.state?.settings);
  const sessions = useApp((s) => s.sessions);
  const updateSettings = useApp((s) => s.updateSettings);
  const route = useUi((s) => s.route);
  const navigate = useUi((s) => s.navigate);
  const focusTick = useUi((s) => s.searchFocusTick);
  // A small window may already be narrow at launch. Dismiss its overlay when
  // navigating, and when a resize or zoom change first enters this layout.
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 760px)");
    const closeOverlay = () => {
      const app = useApp.getState();
      if (mq.matches && app.state && !app.state.settings.sidebarCollapsed) void app.updateSettings({ sidebarCollapsed: true });
    };
    closeOverlay();
    mq.addEventListener("change", closeOverlay);
    return () => mq.removeEventListener("change", closeOverlay);
  }, [route]);
  const allowHost = settings?.allowHostSessions ?? false;
  const [filter, filterBy] = useState("all");
  const jobs = useSideJobs((s) => s.jobs);
  const [selection, select] = useState<string[]>();
  const [working, wait] = useState(false);
  useEffect(() => {
    select(undefined);
    useCopy.setState({ source: undefined });
  }, [settings?.activeProfileId]);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<Map<string, string> | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const newMenu = useMenu();
  const [choosingTemplate, setChoosingTemplate] = useState(false);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!settings?.sidebarCollapsed && window.matchMedia("(max-width:760px)").matches) searchRef.current?.focus();
  }, [settings?.sidebarCollapsed]);

  useEffect(() => {
    if (focusTick) searchRef.current?.focus();
  }, [focusTick]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits(null);
      return;
    }
    let active = true;
    const t = setTimeout(() => {
      void invoke("sessions:search", { query: q })
        .then((r) => {
          if (active) setHits(new Map(r.map((x) => [x.id, x.snippet])));
        })
        .catch(() => {
          if (active) setHits(new Map());
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [query]);

  const collaboration = useCollaboration((s) => s.data);
  const groups = collaboration?.groups ?? [];
  const { pinned, recent, archived } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (s: SessionSummary) => !q || s.title.toLowerCase().includes(q) || (hits?.has(s.id) ?? false);
    const list = sessions
      .filter(
        (s) =>
          filter === "all" ||
          (filter === "waiting"
            ? s.status === "waiting" || jobs[s.id] === "approval"
            : filter === "unread"
              ? s.unread
              : !!s.workInProgress || isBusyStatus(s.status) || s.status === "starting" || jobs[s.id] === "working"),
      )
      .filter((s) => match(s) || (!!collaboration && !!groupFor(collaboration, s.id)?.name.toLowerCase().includes(q)));
    return {
      pinned: list.filter((s) => s.pinned && !s.archived),
      recent: list.filter((s) => !s.pinned && !s.archived),
      archived: list.filter((s) => s.archived),
    };
  }, [sessions, query, hits, collaboration, filter, jobs]);

  if (!settings) return null;
  const collapsed = settings.sidebarCollapsed;
  const activeId = route.kind === "session" ? route.id : null;
  const chosen = sessions.filter((s) => selection?.includes(s.id) && !s.archived);
  async function bulk(action: string) {
    wait(true);
    try {
      if (action === "archive") {
        if (
          !(await confirmDialog({
            title: "Archive " + chosen.length + " sessions?",
            message: chosen.map((s) => s.title).join("\n"),
            confirmLabel: "Archive sessions",
          }))
        )
          return;
        for (const s of chosen) {
          if (useApp.getState().state?.settings.activeProfileId !== settings?.activeProfileId) return;
          if (!(await call("session:update", { sessionId: s.id, patch: { archived: true } }))) return;
        }
      } else if (!(await changePico({ kind: "moveMany", sessionIds: chosen.map((s) => s.id), id: action || null }))) return;
      select(undefined);
    } finally {
      wait(false);
    }
  }
  const renderItem = (s: SessionSummary) =>
    selection ? (
      <label className="row" style={{ padding: 8 }} key={s.id}>
        <input
          disabled={working}
          type="checkbox"
          checked={selection.includes(s.id)}
          onChange={(e) => select(e.target.checked ? [...selection, s.id] : selection.filter((x) => x !== s.id))}
        />
        <span className="ellipsis">{s.title}</span>
      </label>
    ) : (
      <SessionItem key={s.id} s={s} active={s.id === activeId} snippet={hits?.get(s.id) !== s.title ? hits?.get(s.id) : undefined} />
    );
  const recentMap = new Map(recent.map((s) => [s.id, s]));
  const grouped = new Set(groups.flatMap((g) => g.members));
  const loose = recent.filter((s) => !grouped.has(s.id));
  const groupRows = (pin: boolean) =>
    groups
      .filter((g) => g.pinned === pin)
      .map((g) => {
        const members = g.members.flatMap((id) => recentMap.get(id) ?? []);
        if ((query || filter !== "all") && !members.length) return null;
        return (
          <GroupRow key={g.id} g={g} members={members} activeId={activeId} searching={!!query || filter !== "all" || !!selection}>
            {renderItem}
          </GroupRow>
        );
      });
  const archivedOpen = settings.archivedExpanded || ((!!query.trim() || filter !== "all") && archived.length > 0);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(true);
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    let w = startW;
    const move = (ev: MouseEvent) => {
      // Page zoom already applies to clientX: both are CSS pixels.
      w = Math.min(520, Math.max(220, startW + (ev.clientX - startX)));
      document.documentElement.style.setProperty("--sidebar-w", `${w}px`);
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      void updateSettings({ sidebarWidth: Math.round(w) });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <aside
      className={`sidebar${collapsed ? " collapsed" : ""}${dragging ? " dragging" : ""}`}
      style={{ ["--sidebar-w" as string]: `${settings.sidebarWidth}px` }}
      aria-label="Sessions"
      aria-hidden={collapsed}
      inert={collapsed}
      onKeyDown={(e) => {
        containOverlayTab(e);
        if (e.key === "Escape" && window.matchMedia("(max-width:760px)").matches && !e.defaultPrevented && e.currentTarget.contains(e.target as Node)) {
          e.preventDefault();
          void updateSettings({ sidebarCollapsed: true });
        }
      }}
    >
      <GroupDialog />
      <SetupCopy />
      <div className="sb-inner">
        <div className="sb-head">
          <Logo size={28} />
          <span className="sb-brand">pico</span>
          <span className="grow" />
          <button className="icon-btn" aria-label="Commands" title={"Commands (" + binding("palette", settings.bindings) + ")"} onClick={openCommands}>
            <Command size={17} />
          </button>
          <button
            className="icon-btn"
            aria-label={"Collapse sidebar (" + binding("sidebar", settings.bindings) + ")"}
            title={"Collapse sidebar (" + binding("sidebar", settings.bindings) + ")"}
            onClick={() => void updateSettings({ sidebarCollapsed: true })}
          >
            <PanelLeftClose size={18} />
          </button>
        </div>

        <div className="sb-search">
          <Search size={15} className="sb-search-icon" />
          <input
            ref={searchRef}
            className="input"
            placeholder="Search sessions"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            aria-label="Search sessions"
          />
          {query && (
            <button className="icon-btn sm sb-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
        </div>

        <div className="row" style={{ margin: "0 12px 6px" }}>
          <select
            className="select grow"
            style={{ minWidth: 0, fontSize: 12 }}
            aria-label="Filter sessions"
            value={filter}
            onChange={(e) => filterBy(e.target.value)}
          >
            <option value="all">All sessions</option>
            <option value="waiting">Needs input</option>
            <option value="working">Working</option>
            <option value="unread">Unread</option>
          </select>
          {filter !== "all" && (
            <button className="icon-btn sm" aria-label="Clear session filter" onClick={() => filterBy("all")}>
              <X size={14} />
            </button>
          )}
          <button className="btn xs" disabled={working} onClick={() => select(selection ? undefined : [])}>
            {selection ? "Done" : "Select"}
          </button>
        </div>
        {selection && (
          <div className="row wrap" style={{ margin: "0 12px 6px" }}>
            <select
              className="select grow"
              aria-label="Move selected sessions"
              style={{ width: 100 }}
              disabled={!chosen.length || working}
              value="pick"
              onChange={(e) => void bulk(e.target.value)}
            >
              <option disabled value="pick">
                Move {chosen.length}…
              </option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
              <option value="">Ungroup</option>
            </select>
            <button className="btn xs" disabled={!chosen.length || working} onClick={() => void bulk("archive")}>
              Archive
            </button>
          </div>
        )}
        <div className="sb-new">
          <button
            className="btn primary grow"
            onClick={() => void newSession()}
            disabled={action.checking}
            title={`${action.label} (${binding("new", settings.bindings)})`}
          >
            {!action.checking && !action.section && <Plus size={16} />} {action.label}
          </button>
          <button className="btn primary sb-new-more" aria-label="More new-session options" onClick={(e) => newMenu.openAt(e.currentTarget)}>
            <ChevronDown size={16} />
          </button>
          {choosingTemplate && <TemplatePicker close={() => setChoosingTemplate(false)} create={(id) => void newSession("container", id)} />}
          {newMenu.anchor && (
            <Menu
              anchor={newMenu.anchor}
              align="end"
              onClose={newMenu.close}
              items={[
                { label: "New group…", icon: <Layers3 size={15} />, onClick: () => organize() },
                { label: "New from template…", icon: <Layers3 size={15} />, onClick: () => setChoosingTemplate(true) },
                { label: "Container session (isolated)", icon: <Box size={15} />, onClick: () => void newSession("container") },
                {
                  label: allowHost ? "Host session (no isolation)" : "Host sessions are disabled",
                  icon: <Monitor size={15} />,
                  disabled: !allowHost,
                  onClick: () => void newSession("host"),
                },
                { separator: true, label: "" },
                {
                  label: "Import pi session (.jsonl)…",
                  icon: <Upload size={15} />,
                  onClick: async () => {
                    const files = await invoke("app:pickFiles", { title: "Import pi session" });
                    if (files[0]) {
                      const s = await call("sessions:import", { path: files[0] }, "Import failed");
                      if (s) navigate({ kind: "session", id: s.id });
                    }
                  },
                },
              ]}
            />
          )}
        </div>

        <nav
          className="sb-list"
          aria-label="Session list"
          onDragOver={(e) => {
            if ([GROUP_MIME, SESSION_MIME].some((t) => e.dataTransfer.types.includes(t))) e.preventDefault();
          }}
          onDrop={(e) => {
            const sessionId = e.dataTransfer.getData(SESSION_MIME),
              id = e.dataTransfer.getData(GROUP_MIME);
            if (sessionId) void changePico({ kind: "move", id: null, sessionId });
            else if (id) void changePico({ kind: "order", id });
          }}
        >
          {(pinned.length > 0 || groups.some((g) => g.pinned)) && <div className="sb-group">Pinned</div>}
          {pinned.map(renderItem)}
          {groupRows(true)}
          {groupRows(false)}
          {!!loose.length && (!!pinned.length || !!groups.length) && <div className="sb-group">Recent</div>}
          {loose.map(renderItem)}
          {!pinned.length && !recent.length && <div className="sb-empty">{query || filter !== "all" ? "No matching sessions" : "No sessions yet"}</div>}
        </nav>

        <div className="sb-archived">
          <button
            className="sb-archived-head"
            aria-expanded={archivedOpen}
            onClick={() => void updateSettings({ archivedExpanded: !settings.archivedExpanded })}
          >
            {archivedOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <Archive size={14} />
            <span className="grow">Archived</span>
            <span className="sb-count">{archived.length}</span>
          </button>
          {archivedOpen && (
            <div className="sb-archived-list">
              {archived.map((s) => (
                <SessionItem key={s.id} s={s} active={s.id === activeId} />
              ))}
              {!archived.length && <div className="sb-empty">Nothing archived</div>}
            </div>
          )}
        </div>

        <div className="sb-foot">
          <ProfileSwitcher />
          <button
            className={`icon-btn${route.kind === "page" && route.page === "containers" ? " active" : ""}`}
            aria-label="Containers"
            title="Containers"
            onClick={() => navigate({ kind: "page", page: "containers" })}
          >
            <Box size={18} />
          </button>
          <button
            className={`icon-btn${route.kind === "page" && route.page === "metrics" ? " active" : ""}`}
            aria-label="Metrics"
            title="Metrics"
            onClick={() => navigate({ kind: "page", page: "metrics" })}
          >
            <BarChart3 size={18} />
          </button>
          <button
            className={`icon-btn${route.kind === "page" && route.page === "extensions" ? " active" : ""}`}
            aria-label="Extensions"
            title="Extensions"
            onClick={() => navigate({ kind: "page", page: "extensions" })}
          >
            <Puzzle size={18} />
          </button>
          <button
            className={`icon-btn${route.kind === "page" && route.page === "settings" ? " active" : ""}`}
            aria-label="Settings"
            title={"Settings (" + binding("settings", settings.bindings) + ")"}
            onClick={() => navigate({ kind: "page", page: "settings" })}
          >
            <Settings size={18} />
          </button>
        </div>
      </div>
      {!collapsed && <div className="sb-resizer" onMouseDown={startResize} role="separator" aria-orientation="vertical" aria-label="Resize sidebar" />}
      {!collapsed && <div className="sb-backdrop" onClick={() => void updateSettings({ sidebarCollapsed: true })} aria-hidden />}
    </aside>
  );
}

/** Button shown in page headers when the sidebar is collapsed. */
export function SidebarToggle() {
  const shortcut = useApp((s) => binding("sidebar", s.state?.settings.bindings));
  const collapsed = useApp((s) => s.state?.settings.sidebarCollapsed);
  const updateSettings = useApp((s) => s.updateSettings);
  if (!collapsed) return null;
  return (
    <button
      className="icon-btn"
      aria-label={"Show sidebar (" + shortcut + ")"}
      title={"Show sidebar (" + shortcut + ")"}
      onClick={() => void updateSettings({ sidebarCollapsed: false })}
    >
      <Logo size={24} />
    </button>
  );
}

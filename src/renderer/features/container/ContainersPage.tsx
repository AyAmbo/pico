import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Box, ExternalLink, RefreshCw, Square, Trash2 } from "lucide-react";
import { formatBytes, relativeTime } from "@shared/format";
import type { ContainerState, ManagedContainer } from "@shared/types";
import { confirmDialog } from "../../components/dialogs";
import { Empty, Spinner, Stat } from "../../components/primitives";
import { invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { toast, useUi } from "../../stores/ui";
import { SidebarToggle, switchProfile } from "../sidebar/Sidebar";
import "./container.css";

const STATES: Record<ContainerState, string> = {
  running: "Running",
  paused: "Paused",
  exited: "Stopped",
  created: "Created",
  missing: "Missing",
  unknown: "Unknown",
};

const stateOrder: ContainerState[] = ["running", "paused", "created", "exited", "unknown", "missing"];

function rate(value: number | null): string {
  return value == null ? "–" : `${formatBytes(value < 1024 ? Math.round(value) : value)}/s`;
}

function ContainerCard({ container, busy, manage }: { container: ManagedContainer; busy: boolean; manage: (action: "stop" | "delete") => void }) {
  const { usage, traffic, state, session, profile, name } = container;
  const live = state === "running" || state === "paused" || ["running", "paused", "unknown"].includes(container.helperState ?? "");
  const openSession = async () => {
    if (!session || !profile) return;
    if (useApp.getState().state?.activeProfile?.id !== profile.id && !(await switchProfile(profile.id))) return;
    const ui = useUi.getState();
    ui.setSessionTab(session.id, "container");
    ui.navigate({ kind: "session", id: session.id });
  };
  return (
    <article className="card container-overview-card" aria-label={session?.title ?? name}>
      <div className="row wrap container-overview-heading">
        <div className="col grow">
          <div className="row wrap">
            <h3>{session?.title ?? name}</h3>
            <span className={`pill ${state === "running" ? "ok" : state === "paused" ? "warn" : ""}`}>{STATES[state]}</span>
            {container.helperState && container.helperState !== state && <span className="pill warn">Network helper · {STATES[container.helperState]}</span>}
          </div>
          <div className="muted container-meta">
            <span>
              {profile?.name ?? "Unknown profile"}
              {!session && " · No linked session"}
            </span>
            {session && <code>{name}</code>}
          </div>
        </div>
        <div className="row wrap">
          {session && profile && (
            <button className="btn sm" onClick={() => void openSession()}>
              Open session
            </button>
          )}
          {live && (
            <button className="btn sm" disabled={busy} onClick={() => manage("stop")}>
              <Square size={13} /> Stop
            </button>
          )}
          <button className="btn sm danger" disabled={busy} onClick={() => manage("delete")}>
            <Trash2 size={14} /> Delete
          </button>
        </div>
      </div>

      {live && (
        <dl className="container-usage">
          <div>
            <dt>CPU</dt>
            <dd>{usage?.cpuPercent == null ? "–" : `${usage.cpuPercent.toFixed(1)}%`}</dd>
          </div>
          <div>
            <dt>Memory</dt>
            <dd>{usage?.memUsage || "–"}</dd>
          </div>
          <div>
            <dt>Processes</dt>
            <dd>{usage?.pids ?? "–"}</dd>
          </div>
          {usage?.blockIo && (
            <div>
              <dt>Disk read / written</dt>
              <dd>{usage.blockIo}</dd>
            </div>
          )}
          <div>
            <dt>Network receive / send</dt>
            {traffic ? (
              <>
                <dd className="network-rates">
                  <span>
                    <ArrowDown size={13} aria-label="Received" /> {rate(traffic.receivedPerSecond)}
                  </span>
                  <span>
                    <ArrowUp size={13} aria-label="Sent" /> {rate(traffic.sentPerSecond)}
                  </span>
                </dd>
                <dd className="muted network-total">
                  {formatBytes(traffic.received)} received · {formatBytes(traffic.sent)} sent
                </dd>
              </>
            ) : (
              <dd className="muted">{state === "paused" ? "Paused" : "Unavailable"}</dd>
            )}
          </div>
        </dl>
      )}

      <dl className="container-ports">
        {state === "running" && (
          <div>
            <dt>Listening TCP</dt>
            <dd>{container.listeningTcp?.join(", ") || (container.listeningTcp ? "None" : "Unavailable")}</dd>
          </div>
        )}
        <div>
          <dt>Host ports</dt>
          <dd className="row wrap">
            {container.portForwards.map((port) => {
              const url = state === "running" && port.boundPort !== null ? `http://127.0.0.1:${port.boundPort}` : null;
              return url ? (
                <a
                  className="port-forward-url"
                  key={port.containerPort}
                  href={url}
                  onClick={(event) => {
                    event.preventDefault();
                    void invoke("app:openExternal", { url });
                  }}
                >
                  127.0.0.1:{port.boundPort} → {port.containerPort}/tcp <ExternalLink size={12} />
                </a>
              ) : (
                <span key={port.containerPort} className={port.error ? "port-forward-error" : "muted"}>
                  {port.hostPort ?? "Auto"} → {port.containerPort}/tcp{port.error ? ` · ${port.error}` : state === "paused" ? " · Paused" : " · Saved"}
                </span>
              );
            })}
            {container.publishedPorts.map((port) => {
              const range = (start: number) => (port.count > 1 ? `${start}–${start + port.count - 1}` : start);
              const host = port.host.includes(":") ? `[${port.host}]` : port.host;
              return (
                <span key={`${host}-${port.hostPort}-${port.protocol}`}>
                  {host}:{range(port.hostPort)} → {range(port.containerPort)}/{port.protocol}
                  {!live && " · Saved"}
                </span>
              );
            })}
            {!container.portForwards.length && !container.publishedPorts.length && "None"}
          </dd>
        </div>
      </dl>

      <div className="container-meta muted">
        <code>{container.image}</code>
        {container.createdAt > 0 && <span title={new Date(container.createdAt).toLocaleString()}>Created {relativeTime(container.createdAt)}</span>}
        {live && container.startedAt > 0 && <span title={new Date(container.startedAt).toLocaleString()}>Started {relativeTime(container.startedAt)}</span>}
      </div>
    </article>
  );
}

export function ContainersPage() {
  const recovery = useApp((s) => s.state?.unverifiedContainers);
  const inventoryUnknown = recovery?.length === 0;
  const [containers, setContainers] = useState<ManagedContainer[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [pending, setPending] = useState<string | null>(null);
  const request = useRef<Promise<void> | null>(null);

  const refresh = useCallback(() => {
    request.current ??= invoke("containers:list", undefined)
      .then((rows) => {
        setContainers(rows);
        setError("");
      })
      .catch((cause) => {
        setContainers(null);
        setError((cause as Error).message);
      })
      .finally(() => {
        request.current = null;
      });
    return request.current;
  }, []);
  useEffect(() => {
    if (inventoryUnknown) return;
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 4000);
    return () => clearInterval(timer);
  }, [refresh, inventoryUnknown, !!recovery]);

  const manage = async (container: ManagedContainer, action: "stop" | "delete") => {
    if (
      action === "delete" &&
      !(await confirmDialog({
        title: "Delete container?",
        message: `Delete ${container.name} and its writable filesystem. Pico keeps the session’s history, workspace and settings.`,
        confirmLabel: "Delete container",
        danger: true,
      }))
    )
      return;
    setPending(container.id);
    try {
      await invoke("containers:manage", { containerId: container.id, action });
      toast("success", action === "stop" ? "Container stopped" : "Container deleted");
    } catch (cause) {
      toast("error", action === "stop" ? "Could not stop container" : "Could not delete container", (cause as Error).message);
    } finally {
      await request.current;
      await refresh();
      setPending(null);
    }
  };

  const rows = containers ?? [];
  const running = rows.filter((row) => row.state === "running").length;
  const paused = rows.filter((row) => row.state === "paused").length;
  const needle = query.trim().toLowerCase();
  const shown = rows
    .filter((row) => filter === "all" || row.state === filter)
    .filter((row) => !needle || [row.name, row.image, row.profile?.name, row.session?.title].some((value) => value?.toLowerCase().includes(needle)))
    .sort((a, b) => stateOrder.indexOf(a.state) - stateOrder.indexOf(b.state) || b.createdAt - a.createdAt);

  return (
    <>
      <div className="page-head">
        <SidebarToggle />
        <Box size={18} className="accent-text" />
        <h1 className="grow">Containers</h1>
        <button className="icon-btn" aria-label="Refresh containers" title="Refresh" disabled={!!recovery} onClick={() => void refresh()}>
          <RefreshCw size={16} />
        </button>
      </div>
      <div className="page">
        <div className="page-inner">
          {error && !recovery && (
            <div className="banner danger" role="alert">
              <span className="grow">Container status unknown. {error}</span>
              <button className="btn sm" onClick={() => void refresh()}>
                Retry
              </button>
            </div>
          )}
          {inventoryUnknown ? (
            <p className="muted">Use Retry above to check previous containers before starting a new one. Host sessions are still available if enabled.</p>
          ) : (
            !containers && !error && <Spinner />
          )}
          {containers && !inventoryUnknown && (
            <>
              <div className="stats container-overview-stats">
                <Stat label="Total containers" value={rows.length} sub="Across all profiles" />
                <Stat label="Running" value={running} />
                <Stat label="Paused" value={paused} />
                <Stat label="Stopped or created" value={rows.filter((row) => row.state === "exited" || row.state === "created").length} />
              </div>
              {rows.length > 0 && (
                <div className="row wrap container-overview-filters">
                  <input
                    className="input sm grow"
                    type="search"
                    aria-label="Search containers"
                    placeholder="Search sessions, profiles or containers"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <select className="input sm" aria-label="Filter by container status" value={filter} onChange={(event) => setFilter(event.target.value)}>
                    <option value="all">All statuses</option>
                    {stateOrder
                      .filter((state) => state !== "missing")
                      .map((state) => (
                        <option key={state} value={state}>
                          {STATES[state]}
                        </option>
                      ))}
                  </select>
                </div>
              )}
              {shown.map((container) => (
                <ContainerCard key={container.id} container={container} busy={pending !== null} manage={(action) => void manage(container, action)} />
              ))}
              {!shown.length && (
                <Empty icon={<Box size={30} />} title={rows.length ? "No matching containers" : "No containers yet"}>
                  {!rows.length && "Start a container session to create one."}
                </Empty>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

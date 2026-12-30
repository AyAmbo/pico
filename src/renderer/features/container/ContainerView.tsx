import { useCallback, useEffect, useState } from "react";
import { Box, Cpu, Globe, Network, Plus, RefreshCw, RotateCcw, Shield, X } from "lucide-react";
import type { ContainerInfo } from "@shared/ipc";
import { isUserEnvName } from "@shared/policy";
import type { ContainerConfig, NetworkMode, SessionSummary, WireGuardProfile } from "@shared/types";
import { isPrivateLanSubnet, isWireGuardHostPort, wireGuardHostPorts } from "@shared/wireguard";
import { call, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { Segmented, Spinner, Toggle } from "../../components/primitives";
import { toast } from "../../stores/ui";
import { confirmDialog } from "../../components/dialogs";
import { WireGuardRoutes } from "./WireGuardRoutes";
import { WireGuardDns } from "./WireGuardDns";
import { SessionSoftware } from "./SessionSoftware";
import { PortForwardPanel } from "./PortForwardPanel";
import "./container.css";

function ListEditor({
  values,
  placeholder,
  onChange,
  validate,
  label,
}: {
  values: string[];
  placeholder: string;
  onChange: (v: string[]) => void;
  validate: (s: string) => boolean;
  label: string;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const v = draft.trim();
    if (!v) return;
    if (!validate(v)) {
      toast("error", `Invalid value: ${v}`);
      return;
    }
    if (!values.includes(v)) onChange([...values, v]);
    setDraft("");
  };
  return (
    <div className="list-editor">
      <div className="chips">
        {values.map((v) => (
          <span key={v} className="chip mono">
            {v}
            <button aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              <X size={12} />
            </button>
          </span>
        ))}
      </div>
      <div className="row">
        <input
          className="input sm grow"
          value={draft}
          placeholder={placeholder}
          aria-label={label}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button className="btn sm" onClick={add}>
          <Plus size={14} /> Add
        </button>
      </div>
    </div>
  );
}

const isCidr = (s: string) => /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/.test(s) || /^[0-9a-f:]+\/\d{1,3}$/i.test(s);
const isHost = (s: string) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s) || /^[a-z0-9-]+$/i.test(s);

const limits = {
  cpus: [0.1, 256],
  memoryMb: [64, 1048576],
  pidsLimit: [16, 1000000],
  idleStopMinutes: [0, 10000],
} as const;
type Limit = keyof typeof limits;

function LimitField({
  field,
  label,
  hint,
  value,
  reset,
  save,
}: {
  field: Limit;
  label: string;
  hint: string;
  value: number | null;
  reset: React.ReactNode;
  save: (value: number | null) => Promise<boolean>;
}) {
  const saved = String(value ?? "");
  const [draft, setDraft] = useState(saved);
  const [pending, setPending] = useState(false);
  const [min, max] = limits[field];
  const empty = draft.trim() === "";
  const n = Number(draft);
  const valid = empty ? field !== "idleStopMinutes" : /^\d*\.?\d+$/.test(draft) && n >= min && n <= max && (field === "cpus" || Number.isInteger(n));
  const revert = () => setDraft(saved);
  return (
    <form
      className={`field${reset ? " over" : ""}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid || pending || draft === saved) return;
        setPending(true);
        try {
          if (await save(empty ? null : n)) setDraft(empty ? "" : String(n));
        } finally {
          setPending(false);
        }
      }}
    >
      <label htmlFor={field}>{label}</label>
      <div className="row">
        <input
          className="input sm grow"
          id={field}
          inputMode={field === "cpus" ? "decimal" : "numeric"}
          aria-invalid={!valid}
          value={draft}
          placeholder="unlimited"
          disabled={pending}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") revert();
          }}
        />
        {reset}
      </div>
      <span className="hint">{valid ? hint : `Enter ${min}–${max}${field === "idleStopMinutes" ? "" : " or clear for unlimited"}`}</span>
      {draft !== saved && (
        <div className="row wrap">
          <button className="btn sm primary" disabled={!valid || pending}>
            Apply
          </button>
          <button className="btn sm" type="button" disabled={pending} onClick={revert}>
            Cancel
          </button>
        </div>
      )}
    </form>
  );
}

/** Editor for container configuration. With `sessionId`, edits the session override. */
export function ContainerSettings({ sessionId, info }: { sessionId: string | null; info?: ContainerInfo | null }) {
  const [defaults, setDefaults] = useState<ContainerConfig | null>(null);
  const [override, setOverride] = useState<Partial<ContainerConfig>>({});
  const [choosingWireGuard, setChoosingWireGuard] = useState(false);
  const [vpnProfiles, setVpnProfiles] = useState<WireGuardProfile[]>([]);
  const [lan, setLan] = useState<string[]>([]);
  const sessionOverride = useSessionOverride(sessionId);
  const hold = useApp((s) => s.sessions.find((x) => x.id === sessionId)?.idleHold);
  const proceed = async (keys: string[]) =>
    !hold ||
    keys.every((k) => k === "idleStopMinutes") ||
    (await confirmDialog({
      title: "Change a worker with a background task?",
      message: "A task has requested extra running time. Replacing this container can end that task.",
      confirmLabel: "Continue",
      danger: true,
    }));

  useEffect(() => {
    void invoke("container:getDefaults", undefined).then(setDefaults);
    void invoke("container:detectLan", undefined).then(setLan);
    void call("container:listWireGuard", undefined, "Could not load WireGuard configurations").then((profiles) => {
      if (profiles) setVpnProfiles(profiles);
    });
  }, []);
  useEffect(() => {
    if (sessionOverride) setOverride(sessionOverride);
  }, [sessionOverride]);

  if (!defaults) return <Spinner />;
  const cfg: ContainerConfig = { ...defaults, ...(sessionId ? override : {}) };
  const vpn = vpnProfiles.find((profile) => profile.id === cfg.wireGuardProfileId);
  const network = choosingWireGuard ? "wireguard" : cfg.network;
  const detectedLan = network === "wireguard" ? lan.filter(isPrivateLanSubnet) : lan;
  const isOver = (k: keyof ContainerConfig) => !!sessionId && k in override;

  const update = async (patch: Partial<ContainerConfig>) => {
    if (!(await proceed(Object.keys(patch)))) return false;
    if (sessionId) {
      const next = { ...override, ...patch };
      setOverride(next);
      const result = await call("container:setOverride", { sessionId, override: next }, "Could not save");
      if (!result) setOverride(sessionOverride ?? {});
      return !!result;
    } else {
      const r = await call("container:setDefaults", { patch }, "Could not save");
      // A failed save may still have been stored (e.g. a stop was not confirmed): re-read.
      setDefaults(r ?? (await invoke("container:getDefaults", undefined)));
      return !!r;
    }
  };
  const reset = async (k: keyof ContainerConfig) => {
    if (!(await proceed([k]))) return;
    if (k === "network") setChoosingWireGuard(false);
    const { [k]: _, ...rest } = override;
    setOverride(rest);
    if (sessionId) await call("container:setOverride", { sessionId, override: rest }, "Could not save");
  };
  const resetBtn = (k: keyof ContainerConfig) =>
    isOver(k) ? (
      <button type="button" className="icon-btn sm" title="Use profile default" aria-label="Use profile default" onClick={() => void reset(k)}>
        <RotateCcw size={13} />
      </button>
    ) : null;

  const numField = (k: Limit, label: string, hint: string) => (
    <LimitField
      key={`${sessionId}:${k}:${cfg[k]}`}
      field={k}
      label={label}
      hint={hint}
      value={cfg[k]}
      reset={resetBtn(k)}
      save={(value) => update({ [k]: value })}
    />
  );

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className={`card${isOver("network") ? " over" : ""}`}>
        <div className="row">
          <Network size={16} className="accent-text" />
          <h3 className="grow">Network {resetBtn("network")}</h3>
        </div>
        <Segmented
          label="Network mode"
          className="network-modes"
          value={network}
          onChange={(mode: NetworkMode) => {
            const needsConfig = mode === "wireguard" && !cfg.wireGuardProfileId;
            setChoosingWireGuard(needsConfig);
            if (!needsConfig) void update({ network: mode });
          }}
          options={[
            {
              value: "full",
              label: (
                <>
                  <Globe size={14} /> Full internet
                </>
              ),
            },
            {
              value: "lan",
              label: (
                <>
                  <Network size={14} /> LAN only
                </>
              ),
            },
            {
              value: "lan-allowlist",
              label: (
                <>
                  <Shield size={14} /> LAN + allowlist
                </>
              ),
            },
            {
              value: "wireguard",
              label: (
                <>
                  <Shield size={14} /> WireGuard
                </>
              ),
            },
          ]}
        />
        <p className="muted net-desc">
          {network === "full"
            ? "The container can reach the internet and your local network."
            : network === "lan"
              ? "Only the local network is reachable. Use a LAN model and a local APT mirror or .deb files. DNS is off by default."
              : network === "wireguard"
                ? "Choose the primary VPN for internet access and DNS defaults. Add tunnels for individual networks below."
                : "Local network plus the hosts below (HTTP and HTTPS). Enable model provider APIs for cloud models. Add deb.debian.org to allow Debian package downloads."}
        </p>
        {network === "wireguard" && (
          <div className="field">
            <label htmlFor="wireguard-profile">WireGuard configuration {resetBtn("wireGuardProfileId")}</label>
            <div className="row wrap">
              <select
                id="wireguard-profile"
                className="input sm grow"
                value={cfg.wireGuardProfileId ?? ""}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value) {
                    setChoosingWireGuard(false);
                    void update({ network: "wireguard", wireGuardProfileId: value });
                  }
                }}
              >
                <option value="" disabled>
                  Choose a configuration
                </option>
                {cfg.wireGuardProfileId && !vpnProfiles.some((profile) => profile.id === cfg.wireGuardProfileId) && (
                  <option value={cfg.wireGuardProfileId}>Configuration missing</option>
                )}
                {vpnProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id} disabled={cfg.wireGuardRoutes.some((r) => r.profileId === profile.id)}>
                    {profile.name}
                  </option>
                ))}
              </select>
              <button
                className="btn sm"
                onClick={async () => {
                  const [path] = await invoke("app:pickFiles", { title: "Import a WireGuard configuration" });
                  if (!path) return;
                  const profile = await call("container:importWireGuard", { path }, "Could not import WireGuard configuration");
                  if (!profile) return;
                  setVpnProfiles((current) => [...current, profile].sort((a, b) => a.name.localeCompare(b.name)));
                  setChoosingWireGuard(false);
                  await update({ network: "wireguard", wireGuardProfileId: profile.id });
                }}
              >
                <Plus size={14} /> {vpn ? "Import primary" : "Import .conf"}
              </button>
            </div>
            <span className="hint">
              {vpn && (
                <>
                  {vpn.allowedIPs.includes("0.0.0.0/0") ? "Primary" : "No default IPv4 route"} · {vpn.allowedIPs.join(" · ")}
                  <br />
                </>
              )}
              Give simultaneous sessions distinct WireGuard keys to avoid competing for the same peer.
            </span>
          </div>
        )}
        {network === "wireguard" && vpn && (
          <WireGuardRoutes
            key={JSON.stringify([sessionId, vpn.id, cfg.wireGuardRoutes])}
            primary={vpn}
            profiles={vpnProfiles}
            value={cfg.wireGuardRoutes}
            add={(list) => setVpnProfiles((prev) => [...prev, ...list].sort((a, b) => a.name.localeCompare(b.name)))}
            reset={resetBtn("wireGuardRoutes")}
            save={async (wireGuardRoutes) => {
              await update({ wireGuardRoutes });
            }}
          />
        )}
        {network === "wireguard" && vpn && (
          <WireGuardDns
            key={JSON.stringify([sessionId, vpn.id, cfg.wireGuardDns, cfg.wireGuardRoutes])}
            sessionId={sessionId}
            profile={{ ...vpn, ipv6: vpn.ipv6 || cfg.wireGuardRoutes.some((r) => r.networks.some((net) => net.includes(":"))) }}
            value={cfg.wireGuardDns}
            info={info}
            reset={resetBtn("wireGuardDns")}
            save={async (wireGuardDns) => {
              await update({ wireGuardDns });
            }}
          />
        )}
        {network === "wireguard" && (
          <div className="grid-2" style={{ marginTop: 16 }}>
            <div className={`field${isOver("wireGuardHostPorts") ? " over" : ""}`}>
              <label>Direct host ports (TCP) {resetBtn("wireGuardHostPorts")}</label>
              <ListEditor
                label="Add host TCP port"
                values={wireGuardHostPorts(cfg.wireGuardHostPorts).map(String)}
                placeholder="e.g. 1234"
                validate={(value) => /^[1-9]\d{0,4}$/.test(value) && isWireGuardHostPort(Number(value))}
                onChange={(values) => void update({ wireGuardHostPorts: values.map(Number) })}
              />
              <span className="hint">
                For a model at <code>host.containers.internal:1234</code>, add <strong>1234</strong>. DNS ports 53, 853 and 5353 stay on the VPN.
              </span>
            </div>
            <div className={`field${isOver("wireGuardLan") ? " over" : ""}`}>
              <div className="row">
                <Toggle label="Allow direct LAN access" on={cfg.wireGuardLan === true} onChange={(on) => void update({ wireGuardLan: on })} />
                <span>Allow direct LAN access {resetBtn("wireGuardLan")}</span>
              </div>
              <span className="hint">Connect to devices on private subnets by IP address outside the VPN.</span>
            </div>
          </div>
        )}
        {(network === "lan" || network === "lan-allowlist" || (network === "wireguard" && cfg.wireGuardLan === true)) && (
          <div className="grid-2" style={{ marginTop: 10 }}>
            <div className={`field${isOver("lanSubnets") ? " over" : ""}`}>
              <label>LAN subnets {resetBtn("lanSubnets")}</label>
              <ListEditor
                label="Add subnet"
                values={cfg.lanSubnets}
                placeholder={detectedLan.length ? `auto: ${detectedLan.join(", ")}` : "e.g. 192.168.1.0/24"}
                validate={network === "wireguard" ? isPrivateLanSubnet : isCidr}
                onChange={(v) => void update({ lanSubnets: v })}
              />
              <span className="hint">Empty = auto-detected from this machine ({detectedLan.join(", ") || "none found"}).</span>
              {network === "wireguard" && cfg.lanSubnets.some((net) => !isPrivateLanSubnet(net)) && (
                <span className="hint">WireGuard ignores entries outside private IPv4 and IPv6 ranges.</span>
              )}
            </div>
            {network === "lan-allowlist" && (
              <div className={`field${isOver("allowedHosts") ? " over" : ""}`}>
                <label>Allowed hosts {resetBtn("allowedHosts")}</label>
                <ListEditor
                  label="Add host"
                  values={cfg.allowedHosts}
                  placeholder="e.g. api.example.com"
                  validate={isHost}
                  onChange={(v) => void update({ allowedHosts: v })}
                />
                <div className="row" style={{ marginTop: 4 }}>
                  <Toggle label="Allow model provider APIs" on={cfg.allowProviderHosts} onChange={(v) => void update({ allowProviderHosts: v })} />
                  <span className="hint">Allow model provider APIs (from your credentials and models.json)</span>
                </div>
              </div>
            )}
          </div>
        )}
        {(network === "lan" || network === "lan-allowlist") && (
          <div className={`field${isOver("lanDns") ? " over" : ""}`} style={{ marginTop: 10 }}>
            <div className="row">
              <Toggle label="Allow DNS lookups" on={cfg.lanDns} onChange={(v) => void update({ lanDns: v })} />
              <span>Allow DNS lookups {resetBtn("lanDns")}</span>
            </div>
            <span className="hint">
              {cfg.lanDns
                ? "The container can query its DNS resolver. A resolver may forward lookups to the internet, so names (and data encoded in them) can leave your LAN."
                : "Off: pico looks up the allowed hosts and your models.json endpoints before the container starts; the container itself cannot query DNS. Use IP addresses for other LAN hosts."}
            </span>
          </div>
        )}
      </div>
      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <Cpu size={16} className="accent-text" />
          <h3>Resources & lifecycle</h3>
        </div>
        <div className="grid-4">
          {numField("cpus", "CPUs", "e.g. 2 or 0.5")}
          {numField("memoryMb", "Memory (MB)", "e.g. 4096")}
          {numField("pidsLimit", "Process limit", "max processes")}
          {numField("idleStopMinutes", "Idle stop (min)", "0 = keep running")}
        </div>
        {hold && sessionId && (
          <div className="banner warn row wrap">
            <span className="grow">
              Idle stopping is suspended until {new Date(hold.until).toLocaleTimeString()}
              {hold.pid && " or until PID " + hold.pid + " exits"}. Replacing this worker can end a background job.
            </span>
            <button className="btn sm" onClick={() => void call("session:releaseHold", { sessionId })}>
              Restore idle timer
            </button>
          </div>
        )}
      </div>
      <div className={`card${isOver("env") ? " over" : ""}`}>
        <div className="row" style={{ marginBottom: 8 }}>
          <Box size={16} className="accent-text" />
          <h3 className="grow">Environment variables {resetBtn("env")}</h3>
        </div>
        <EnvEditor env={cfg.env} onChange={(env) => void update({ env })} />
      </div>
      {sessionId && (
        <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
          Changing mounts or networks, or clearing resource limits, can replace the container. Save extra APT packages under Installed software. Workspace files
          and persistent user tools survive replacement.
        </p>
      )}
    </div>
  );
}

function EnvEditor({ env, onChange }: { env: Record<string, string>; onChange: (e: Record<string, string>) => void }) {
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  return (
    <div className="col">
      {Object.entries(env).map(([key, val]) => (
        <div key={key} className="row env-row">
          <span className="mono env-key ellipsis">{key}</span>
          <span className="mono ellipsis grow">{val}</span>
          <button
            className="icon-btn sm"
            aria-label={`Remove ${key}`}
            onClick={() => {
              const { [key]: _, ...rest } = env;
              onChange(rest);
            }}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <div className="row">
        <input
          className="input sm"
          style={{ width: 180 }}
          placeholder="NAME"
          value={k}
          onChange={(e) => setK(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))}
          aria-label="Variable name"
        />
        <input className="input sm grow" placeholder="value" value={v} onChange={(e) => setV(e.target.value)} aria-label="Variable value" />
        <button
          className="btn sm"
          disabled={!isUserEnvName(k)}
          onClick={() => {
            onChange({ ...env, [k]: v });
            setK("");
            setV("");
          }}
        >
          <Plus size={14} /> Add
        </button>
      </div>
      {k && !isUserEnvName(k) && <small className="muted">Choose a valid variable name that pico doesn’t reserve.</small>}
    </div>
  );
}

function useSessionOverride(sessionId: string | null): Partial<ContainerConfig> | null {
  return useApp((st) => (sessionId ? (st.sessions.find((x) => x.id === sessionId)?.containerOverride ?? {}) : null));
}

export function ContainerView({ session }: { session: SessionSummary }) {
  const [info, setInfo] = useState<ContainerInfo | null>(null);
  const load = useCallback(async () => {
    await invoke("session:containerInfo", { sessionId: session.id })
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [session.id]);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load, session.status]);

  if (session.runtime !== "container") {
    return (
      <div className="view-scroll">
        <div className="view-inner">
          <div className="banner warn">
            This session runs directly on the host (no container). Create a container session for isolation and network policies.
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <div className="card">
          <div className="row wrap">
            <Box size={18} className="accent-text" />
            <h3 className="grow mono container-name">{info?.name ?? "…"}</h3>
            <span className={`pill ${info?.state === "running" ? "ok" : info?.state === "paused" ? "warn" : ""}`}>{info?.state ?? "unknown"}</span>
            <button className="icon-btn sm" aria-label="Refresh" onClick={load}>
              <RefreshCw size={14} />
            </button>
          </div>
          {info?.stats && (
            <div className="stats" style={{ marginTop: 12 }}>
              <div className="stat">
                <div className="stat-label">CPU</div>
                <div className="stat-value">{info.stats.cpuPercent == null ? "–" : `${info.stats.cpuPercent.toFixed(1)}%`}</div>
              </div>
              <div className="stat">
                <div className="stat-label">Memory</div>
                <div className="stat-value" style={{ fontSize: 16 }}>
                  {info.stats.memUsage || (info.stats.memPercent == null ? "–" : `${info.stats.memPercent.toFixed(1)}%`)}
                </div>
              </div>
              <div className="stat">
                <div className="stat-label">Processes</div>
                <div className="stat-value">{info.stats.pids ?? "–"}</div>
              </div>
            </div>
          )}
          {info && info.mounts.length > 0 && (
            <details className="container-mounts">
              <summary>Mounted paths ({info.mounts.length})</summary>
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table className="table mounts-table">
                  <thead>
                    <tr>
                      <th>Inside the container</th>
                      <th>Host path</th>
                      <th>Mode</th>
                    </tr>
                  </thead>
                  <tbody>
                    {info.mounts
                      .slice()
                      .sort((a, b) => a.destination.localeCompare(b.destination))
                      .map((m) => (
                        <tr key={m.destination}>
                          <td className="mono">{m.destination}</td>
                          <td className="mono">{m.source}</td>
                          <td>{m.mode}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          {info?.state === "missing" && (
            <p className="muted" style={{ marginBottom: 0 }}>
              The container is created when the session starts.
            </p>
          )}
        </div>
        <SessionSoftware key={session.id} session={session} refresh={load} />
        <PortForwardPanel session={session} info={info} refresh={load} />
        <div>
          <h2 className="view-title">Configuration for this session</h2>
          <p className="muted view-desc">Inherits the profile defaults (Settings → Containers). Highlighted values are overridden for this session.</p>
        </div>
        <ContainerSettings key={session.id} sessionId={session.id} info={info} />
      </div>
    </div>
  );
}

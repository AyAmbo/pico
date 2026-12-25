import { useEffect, useRef, useState } from "react";
import {
  Box,
  Check,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Info,
  KeyRound,
  Keyboard,
  LogIn,
  Layers3,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Settings as SettingsIcon,
  Shield,
  Sun,
  Trash2,
} from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import type { ProviderInfo } from "@shared/ipc";
import type { PiModel } from "@shared/types";
import { call, invoke, on } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useUi, type SettingsSection } from "../../stores/ui";
import { Modal, Segmented, Spinner, Toggle } from "../../components/primitives";
import { SidebarToggle } from "../sidebar/Sidebar";
import { PermissionTreeEditor } from "../permissions/PermissionsView";
import { GrantsEditor } from "../access/AccessView";
import { TemplateSettings } from "../container/TemplateSettings";
import { ContainerSettings } from "../container/ContainerView";
import { HOTKEYS, ChangelogModal } from "../chat/ChatModals";
import { palette } from "../../lib/theme";
import "./settings.css";

const SECTIONS: { id: SettingsSection; label: string; icon: React.ReactNode }[] = [
  { id: "appearance", label: "Appearance", icon: <Palette size={16} /> },
  { id: "providers", label: "Providers & models", icon: <KeyRound size={16} /> },
  { id: "runtime", label: "pi runtime", icon: <Cpu size={16} /> },
  { id: "containers", label: "Containers", icon: <Box size={16} /> },
  { id: "templates", label: "Container templates", icon: <Layers3 size={16} /> },
  { id: "permissions", label: "Permissions", icon: <Shield size={16} /> },
  { id: "access", label: "Folder access", icon: <FolderOpen size={16} /> },
  { id: "sessions", label: "Sessions", icon: <SettingsIcon size={16} /> },
  { id: "shortcuts", label: "Shortcuts", icon: <Keyboard size={16} /> },
  { id: "about", label: "About", icon: <Info size={16} /> },
];

function Row({ title, desc, children }: { title: string; desc?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="label">
        <b>{title}</b>
        {desc && <span>{desc}</span>}
      </div>
      {children}
    </div>
  );
}

function ShadeSlider({ theme, value, onChange }: { theme: "light" | "dark"; value: number; onChange: (v: number) => void }) {
  const swatches = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div className="shade">
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-label={`${theme} background shade`}
      />
      <div className="shade-swatches">
        {swatches.map((s) => (
          <button
            key={s}
            className={`swatch${Math.abs(s - value) < 0.02 ? " on" : ""}`}
            style={{ background: palette(theme, s)["--bg"] }}
            title={palette(theme, s)["--bg"]}
            aria-label={`Shade ${s * 100}%`}
            onClick={() => onChange(s)}
          >
            {Math.abs(s - value) < 0.02 && <Check size={12} color={theme === "dark" ? "#fff" : "#000"} />}
          </button>
        ))}
      </div>
    </div>
  );
}

function Appearance() {
  const s = useApp((st) => st.state?.settings);
  const update = useApp((st) => st.updateSettings);
  if (!s) return null;
  return (
    <div className="card">
      <Row title="Theme" desc="Light = white & orange, dark = black & orange.">
        <Segmented
          label="Theme"
          value={s.theme}
          onChange={(theme) => void update({ theme })}
          options={[
            {
              value: "light",
              label: (
                <>
                  <Sun size={14} /> Light
                </>
              ),
            },
            {
              value: "dark",
              label: (
                <>
                  <Moon size={14} /> Dark
                </>
              ),
            },
            {
              value: "system",
              label: (
                <>
                  <Monitor size={14} /> System
                </>
              ),
            },
          ]}
        />
      </Row>
      <Row title="Light background" desc="From pure white to light grey.">
        <ShadeSlider theme="light" value={s.lightShade} onChange={(lightShade) => void update({ lightShade })} />
      </Row>
      <Row title="Dark background" desc="From pure black to dark grey.">
        <ShadeSlider theme="dark" value={s.darkShade} onChange={(darkShade) => void update({ darkShade })} />
      </Row>
      <Row title="Interface size" desc="Scales the whole app (Ctrl + / Ctrl − / Ctrl 0). In a small window, enlargement is limited so everything still fits.">
        <div className="row">
          <input
            type="range"
            min={0.75}
            max={2}
            step={0.05}
            value={s.uiScale}
            onChange={(e) => void update({ uiScale: Number(e.target.value) })}
            aria-label="Interface size"
          />
          <span className="mono" style={{ width: 44 }}>
            {Math.round(s.uiScale * 100)}%
          </span>
        </div>
      </Row>
      <Row title="Chat text size" desc="Font size of conversations.">
        <div className="row">
          <input
            type="range"
            min={11}
            max={24}
            step={1}
            value={s.chatFontSize}
            onChange={(e) => void update({ chatFontSize: Number(e.target.value) })}
            aria-label="Chat text size"
          />
          <span className="mono" style={{ width: 44 }}>
            {s.chatFontSize}px
          </span>
        </div>
      </Row>
    </div>
  );
}

function LoginTerminal({ provider, onClose }: { provider: string; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      fontSize: 13,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      theme: { background: getComputedStyle(document.documentElement).getPropertyValue("--code-bg").trim() },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const offD = on("login:data", (d) => term.write(d.data));
    const offE = on("login:exit", (d) => {
      setDone(d.code ?? 0);
      setError(d.error ?? null);
    });
    const disp = term.onData((d) => void invoke("login:write", { data: d }));
    void invoke("providers:loginTerminal", { provider }).then(() => {
      fit.fit();
      void invoke("login:resize", { cols: term.cols, rows: term.rows });
    });
    term.focus();
    return () => {
      offD();
      offE();
      disp.dispose();
      term.dispose();
      void invoke("login:close", undefined);
    };
  }, [provider]);
  return (
    <Modal
      title={`Sign in to ${provider}`}
      onClose={onClose}
      wide
      footer={
        <button className="btn primary" onClick={onClose}>
          {done != null ? "Done" : "Close"}
        </button>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        This runs <code>pi auth login {provider}</code>. Follow the instructions — a browser window may open. Credentials are stored in this profile only.
      </p>
      <div ref={host} className="login-term" />
      {done != null && <p className={done === 0 ? "" : "warn-text"}>{error ?? (done === 0 ? "Signed in." : `pi exited with code ${done}.`)}</p>}
    </Modal>
  );
}

function Providers() {
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [models, setModels] = useState<PiModel[]>([]);
  const [keyFor, setKeyFor] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [login, setLogin] = useState<string | null>(null);
  const [modelsJson, setModelsJson] = useState<string | null>(null);
  const load = () => {
    void invoke("providers:list", undefined).then(setProviders);
    void invoke("providers:models", undefined)
      .then(setModels)
      .catch(() => setModels([]));
  };
  useEffect(load, []);
  return (
    <>
      <div className="card">
        <h3>Default model</h3>
        <p className="sub">Used for new sessions in this profile. Switch per session from the model pill in the session header.</p>
        <select
          className="select"
          style={{ width: "100%" }}
          defaultValue=""
          onChange={(e) => {
            const [p, ...m] = e.target.value.split("/");
            if (p && m.length) void call("providers:setDefaultModel", { provider: p, modelId: m.join("/") }, "Could not save");
          }}
          aria-label="Default model"
        >
          <option value="" disabled>
            {models.length ? "Choose a model…" : "No models available — add a provider below"}
          </option>
          {models.map((m) => (
            <option key={`${m.provider}/${m.id}`} value={`${m.provider}/${m.id}`}>
              {m.provider}/{m.id}
            </option>
          ))}
        </select>
      </div>
      <div className="card">
        <h3>Providers</h3>
        <p className="sub">API keys are stored in this profile&apos;s auth.json. Subscription sign-ins (OAuth) open pi&apos;s own login flow.</p>
        {!providers ? (
          <Spinner />
        ) : (
          <div className="col" style={{ gap: 2 }}>
            {providers.map((p) => (
              <div key={p.id} className="provider-row">
                <span className={`prov-dot${p.modelCount ? " ok" : p.hasStoredKey ? " warn" : ""}`} />
                <div className="grow">
                  <b>{p.name}</b> <span className="muted mono">{p.id}</span>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {p.modelCount
                      ? `${p.modelCount} models available`
                      : p.hasStoredKey
                        ? "credential stored"
                        : p.envVar
                          ? `or set ${p.envVar}`
                          : "not configured"}
                  </div>
                </div>
                {keyFor === p.id ? (
                  <div className="row">
                    <input
                      className="input sm"
                      type="password"
                      autoFocus
                      placeholder="API key"
                      value={key}
                      onChange={(e) => setKey(e.target.value)}
                      aria-label={`${p.name} API key`}
                    />
                    <button
                      className="btn sm primary"
                      disabled={!key.trim()}
                      onClick={async () => {
                        const r = await call("providers:setApiKey", { provider: p.id, apiKey: key }, "Could not save key");
                        if (r) setProviders(r);
                        setKeyFor(null);
                        setKey("");
                        load();
                      }}
                    >
                      Save
                    </button>
                    <button className="btn sm" onClick={() => setKeyFor(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="row">
                    {p.authKind !== "oauth" && (
                      <button className="btn sm" onClick={() => (setKeyFor(p.id), setKey(""))}>
                        <KeyRound size={13} /> {p.hasStoredKey ? "Replace key" : "API key"}
                      </button>
                    )}
                    <button className="btn sm" onClick={() => setLogin(p.id)}>
                      <LogIn size={13} /> Sign in
                    </button>
                    {p.hasStoredKey && (
                      <button
                        className="icon-btn sm"
                        aria-label="Remove credential"
                        title="Remove credential (logout)"
                        onClick={async () => {
                          const r = await call("providers:setApiKey", { provider: p.id, apiKey: null });
                          if (r) setProviders(r);
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="card">
        <h3>Custom endpoints (models.json)</h3>
        <p className="sub">Configure endpoints and model limits. Active sessions show a restart prompt when models.json changes.</p>
        {modelsJson == null ? (
          <button className="btn sm" onClick={() => void invoke("providers:getModelsJson", undefined).then(setModelsJson)}>
            Edit models.json
          </button>
        ) : (
          <div className="col">
            <textarea
              className="textarea"
              rows={14}
              value={modelsJson}
              onChange={(e) => setModelsJson(e.target.value)}
              spellCheck={false}
              aria-label="models.json"
            />
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn sm" onClick={() => setModelsJson(null)}>
                Close
              </button>
              <button
                className="btn sm primary"
                onClick={async () => {
                  const r = await call("providers:setModelsJson", { text: modelsJson });
                  if (r && !r.ok) useUi.getState().pushToast({ id: `mj${Date.now()}`, kind: "error", title: "Invalid models.json", message: r.message });
                  else if (r?.ok) {
                    useUi.getState().pushToast({ id: `mj${Date.now()}`, kind: "success", title: "models.json saved" });
                    load();
                  }
                }}
              >
                Save
              </button>
            </div>
          </div>
        )}
      </div>
      {login && (
        <LoginTerminal
          provider={login}
          onClose={() => {
            setLogin(null);
            load();
          }}
        />
      )}
    </>
  );
}

function Runtime() {
  const info = useApp((s) => s.state?.runtime);
  const updating = useUi((s) => s.tasks.some((task) => task.id === "pi-update" && task.state === "running"));
  const [checking, setChecking] = useState(false);
  const [log, setLog] = useState(false);
  const check = async () => {
    setChecking(true);
    try {
      await call("runtime:check", undefined, "Could not check for pi updates");
    } finally {
      setChecking(false);
    }
  };
  useEffect(() => {
    void check();
  }, []);
  const newer = info?.latestVersion && info.activeVersion && info.latestVersion !== info.activeVersion;
  return (
    <>
      <div className="card">
        <div className="row wrap">
          <Cpu size={18} className="accent-text" />
          <h3 className="grow">pi {info?.activeVersion ?? "not installed"}</h3>
          {info?.source === "custom" && <span className="pill warn">custom path</span>}
          {newer ? (
            <span className="pill accent">v{info.latestVersion} available</span>
          ) : info?.latestVersion ? (
            <span className="pill ok">up to date</span>
          ) : null}
        </div>
        <p className="sub" style={{ marginTop: 6 }}>
          pico installs updates in temporary Podman containers using a separate network connection. Session VPNs and network rules do not apply. Running
          sessions keep their version until restarted. You can switch back to an installed version offline.
        </p>
        <div className="row wrap">
          <button className="btn sm" disabled={checking || updating} onClick={() => void check()}>
            {checking ? <Spinner /> : <RefreshCw size={14} />} Check for updates
          </button>
          <button
            className="btn sm primary"
            disabled={checking || updating || !info?.latestVersion || (!newer && !!info.activeVersion)}
            onClick={() => void call("runtime:update", { version: info?.latestVersion ?? undefined }, "Update failed")}
          >
            {updating ? <Spinner /> : <Download size={14} />} {updating ? "Installing…" : info?.activeVersion ? "Update pi" : "Install pi"}
          </button>
          <button className="btn sm" onClick={() => setLog(true)}>
            Changelog
          </button>
        </div>
      </div>
      {info && info.installedVersions.length > 0 && (
        <div className="card">
          <h3>Installed versions</h3>
          <div className="col" style={{ gap: 4, marginTop: 8 }}>
            {info.installedVersions.map((v) => (
              <div key={v} className="row provider-row">
                <span className="mono grow">v{v}</span>
                {v === info.activeVersion ? (
                  <span className="pill ok">active</span>
                ) : (
                  <button className="btn sm" disabled={updating} onClick={() => void call("runtime:activate", { version: v }, "Could not switch version")}>
                    Use this version
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {log && <ChangelogModal onClose={() => setLog(false)} />}
    </>
  );
}

function Containers() {
  const state = useApp((s) => s.state);
  const update = useApp((s) => s.updateSettings);
  const [busy, setBusy] = useState(false);
  const p = state?.podman;
  if (!state || !p) return null;
  return (
    <>
      <div className="card">
        <div className="row wrap">
          <Box size={18} className="accent-text" />
          <h3 className="grow">Podman</h3>
          <span className={`pill ${p.available ? "ok" : "danger"}`}>
            {p.available ? `v${p.version ?? "?"} · ${p.rootless ? "rootless" : "rootful"}` : "not available"}
          </span>
          <button
            className="icon-btn sm"
            aria-label="Refresh"
            onClick={() => void invoke("app:refreshPodman", undefined).then(() => invoke("app:state", undefined).then(useApp.getState().setState))}
          >
            <RefreshCw size={14} />
          </button>
        </div>
        {!p.available && (
          <div className="banner danger" style={{ marginTop: 10 }}>
            <span className="grow">
              {p.error ?? "podman not found"}. Install podman (e.g. <code>sudo apt install podman</code> or <code>sudo dnf install podman</code>) and press
              refresh.
            </span>
          </div>
        )}
        <Row title="Runtime image" desc={<span className="mono">{p.imageTag}</span>}>
          <div className="row">
            <span className={`pill ${p.imageReady ? "ok" : "warn"}`}>{p.imageReady ? "built" : "not built yet"}</span>
            <button
              className="btn sm"
              disabled={!p.available || busy}
              onClick={async () => {
                setBusy(true);
                await call("app:buildImage", undefined, "Build failed");
                setBusy(false);
              }}
            >
              {busy ? <Spinner /> : <RefreshCw size={14} />} {p.imageReady ? "Rebuild" : "Build now"}
            </button>
          </div>
        </Row>
        <Row title="Network backend" desc={`Currently: ${p.networkBackend ?? "–"}. Auto uses pasta (rootless) or slirp4netns (rootful).`}>
          <select
            className="select sm"
            value={state.settings.networkBackend}
            onChange={(e) => void update({ networkBackend: e.target.value as never })}
            aria-label="Network backend"
          >
            <option value="auto">Auto</option>
            <option value="pasta">pasta</option>
            <option value="slirp4netns">slirp4netns</option>
            <option value="bridge">bridge</option>
          </select>
        </Row>
      </div>
      <div className="section-title">Defaults for new and existing sessions</div>
      <ContainerSettings sessionId={null} />
    </>
  );
}

function Sessions() {
  const s = useApp((st) => st.state?.settings);
  const update = useApp((st) => st.updateSettings);
  if (!s) return null;
  return (
    <div className="card">
      <Row
        title="Allow host sessions"
        desc="Host sessions run commands and extensions directly on this computer. Without Podman, extension installs can also run here. Pi updates always require Podman. Turning this off leaves existing sessions running until you stop them."
      >
        <Toggle label="Allow host sessions" on={s.allowHostSessions} onChange={(v) => void update({ allowHostSessions: v })} />
      </Row>
      <Row title="Desktop notifications" desc="Notify when a background session finishes or needs your input.">
        <Toggle label="Desktop notifications" on={s.notifyOnFinish} onChange={(v) => void update({ notifyOnFinish: v })} />
      </Row>
    </div>
  );
}

function About() {
  const state = useApp((s) => s.state);
  if (!state) return null;
  const i = state.info;
  return (
    <div className="card">
      <Row title="pico" desc="A portable desktop app for the pi coding agent. MIT licensed.">
        <span className="mono">v{i.version}</span>
      </Row>
      <Row
        title="Data folder"
        desc={i.portable ? "Portable: everything lives next to the AppImage." : "The AppImage folder is not writable, using a fallback location."}
      >
        <button className="btn sm" onClick={() => void invoke("app:revealPath", { path: `${i.dataDir}/app.json` })}>
          <ExternalLink size={14} /> {i.dataDir}
        </button>
      </Row>
      <Row title="Platform">
        <span className="mono">{i.platform}</span>
      </Row>
    </div>
  );
}

export function SettingsPage({ section }: { section?: SettingsSection }) {
  const navigate = useUi((u) => u.navigate);
  const profileId = useApp((s) => s.state?.activeProfile?.id);
  const cur = section ?? "appearance";
  const title = SECTIONS.find((s) => s.id === cur)?.label ?? "Settings";
  return (
    <>
      <div className="page-head">
        <SidebarToggle />
        <SettingsIcon size={18} className="accent-text" />
        <h1 className="grow">Settings</h1>
      </div>
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              aria-label={s.label}
              className={s.id === cur ? "on" : ""}
              onClick={() => navigate({ kind: "page", page: "settings", section: s.id })}
              title={s.label}
            >
              {s.icon}
              <span>{s.label}</span>
            </button>
          ))}
        </nav>
        <div className="page">
          <div className="page-inner">
            <h2 className="view-title">{title}</h2>
            {cur === "appearance" && <Appearance />}
            {cur === "providers" && <Providers />}
            {cur === "runtime" && <Runtime />}
            {cur === "containers" && <Containers />}
            {cur === "templates" && <TemplateSettings key={profileId} />}
            {cur === "permissions" && (
              <>
                <p className="muted view-desc">Defaults for every session in this profile. Sessions can override any value in their Permissions tab.</p>
                <PermissionTreeEditor sessionId={null} />
              </>
            )}
            {cur === "access" && (
              <>
                <p className="muted view-desc">Folders every session of this profile can access. Sessions can add more or remove inherited ones.</p>
                <GrantsEditor sessionId={null} />
              </>
            )}
            {cur === "sessions" && <Sessions />}
            {cur === "shortcuts" && (
              <div className="card">
                <table className="table">
                  <tbody>
                    {HOTKEYS.map(([k, v]) => (
                      <tr key={k}>
                        <td style={{ width: 200 }}>
                          <kbd>{k}</kbd>
                        </td>
                        <td>{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {cur === "about" && <About />}
          </div>
        </div>
      </div>
    </>
  );
}

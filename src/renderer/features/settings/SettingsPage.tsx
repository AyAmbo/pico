import { useEffect, useState } from "react";
import { DEFAULT_CLEANUP, validInterval, type CleanupSettings } from "@shared/cleanup";
import { SettingRow as Row } from "./SettingRow";
import { AutomaticCompaction } from "./AutomaticCompaction";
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
  Layers3,
  Monitor,
  Moon,
  Palette,
  Plug,
  RefreshCw,
  Settings as SettingsIcon,
  Shield,
  Sparkles,
  Sun,
} from "lucide-react";
import { SkillLibrary } from "../skills/SkillLibrary";
import { Providers } from "../providers/Providers";
import { toast } from "../../stores/ui";
import { call, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useUi, type SettingsSection } from "../../stores/ui";
import { Segmented, Spinner, Toggle } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { SidebarToggle } from "../sidebar/Sidebar";
import { PermissionTreeEditor } from "../permissions/PermissionsView";
import { GrantsEditor } from "../access/AccessView";
import { TemplateSettings } from "../container/TemplateSettings";
import { ContainerSettings } from "../container/ContainerView";
import { Gallery, Typography } from "./Themes";
import { Shortcuts } from "./Commands";
import { ChangelogModal } from "../chat/ChatModals";
import { palette } from "../../lib/theme";
import "./settings.css";

const SECTIONS: { id: SettingsSection; label: string; icon: React.ReactNode }[] = [
  { id: "appearance", label: "Appearance", icon: <Palette size={16} /> },
  { id: "providers", label: "Providers & models", icon: <KeyRound size={16} /> },
  { id: "runtime", label: "pi runtime", icon: <Cpu size={16} /> },
  { id: "containers", label: "Containers", icon: <Box size={16} /> },
  { id: "templates", label: "Container templates", icon: <Layers3 size={16} /> },
  { id: "skills", label: "Skills", icon: <Sparkles size={16} /> },
  { id: "mcp", label: "MCP", icon: <Plug size={16} /> },
  { id: "permissions", label: "Permissions", icon: <Shield size={16} /> },
  { id: "access", label: "Folder access", icon: <FolderOpen size={16} /> },
  { id: "sessions", label: "Sessions", icon: <SettingsIcon size={16} /> },
  { id: "shortcuts", label: "Shortcuts", icon: <Keyboard size={16} /> },
  { id: "about", label: "About", icon: <Info size={16} /> },
];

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
  const info = useApp((st) => st.state?.info);
  const s = useApp((st) => st.state?.settings);
  const update = useApp((st) => st.updateSettings);
  const [zoom, setZoom] = useState(() => window.pico.zoomFactor());
  useEffect(() => {
    const updateZoom = () => setZoom(window.pico.zoomFactor());
    updateZoom();
    window.addEventListener("resize", updateZoom);
    return () => window.removeEventListener("resize", updateZoom);
  }, [s?.uiScale]);
  if (!s) return null;
  const percent = Math.round(zoom * 100);
  return (
    <div className="card">
      <Row title="Theme" desc="Choose a light half and a dark half below. System follows the desktop.">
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
      <Gallery />
      {s.appearance.light === "Pico" && (
        <Row title="Light background" desc="From pure white to light grey.">
          <ShadeSlider theme="light" value={s.lightShade} onChange={(lightShade) => void update({ lightShade })} />
        </Row>
      )}
      {s.appearance.dark === "Pico" && (
        <Row title="Dark background" desc="From pure black to dark grey.">
          <ShadeSlider theme="dark" value={s.darkShade} onChange={(darkShade) => void update({ darkShade })} />
        </Row>
      )}
      <Typography />
      <Row
        title="Interface size"
        desc={
          <>
            Scales the whole app (Ctrl + / Ctrl − / Ctrl 0).{" "}
            {percent < Math.round(s.uiScale * 100) && <strong>{percent}% applied to fit this window. Enlarge the window to use the selected size.</strong>}
          </>
        }
      >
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
      <Row
        title="Hardware acceleration"
        desc={
          <>
            Turn off to draw the interface on the CPU and save GPU memory. Your model server is unaffected.
            {info?.gpuDisabledByFlag && (
              <span style={{ display: "block" }} className="accent-text">
                Software rendering forced by --disable-gpu for this launch.
              </span>
            )}
            {info && s.hardwareAcceleration !== info.accelerationAtLaunch && (
              <span style={{ display: "block" }} className="accent-text" role="status">
                After your tasks finish, quit and reopen pico{info.gpuDisabledByFlag ? " without --disable-gpu" : ""} to apply this change.
              </span>
            )}
          </>
        }
      >
        <Toggle label="Hardware acceleration" on={s.hardwareAcceleration} onChange={(hardwareAcceleration) => void update({ hardwareAcceleration })} />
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
  const [checking, setChecking] = useState(false);
  const building = useUi((u) => u.tasks.some((task) => task.id === "image-build" && task.state === "running"));
  const p = state?.podman;
  if (!state || !p) return null;
  return (
    <>
      <div className="card">
        <div className="row wrap">
          <Box size={18} className="accent-text" />
          <h3 className="grow">Podman</h3>
          <span className={`pill ${p.checking ? "" : p.available ? "ok" : "danger"}`}>
            {p.checking ? "Checking…" : p.available ? `v${p.version ?? "?"} · ${p.rootless ? "rootless" : "rootful"}` : "not available"}
          </span>
          <button
            className="btn sm"
            disabled={checking || !!p.checking}
            onClick={async () => {
              setChecking(true);
              try {
                const podman = await call("app:refreshPodman", undefined, "Could not check Podman");
                if (podman) useApp.setState(({ state }) => (state ? { state: { ...state, podman } } : {}));
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? <Spinner /> : <RefreshCw size={14} />} Refresh
          </button>
        </div>
        {!p.checking && !p.available && (
          <div className="banner danger" style={{ marginTop: 10 }}>
            <span className="grow">
              <strong>Podman is unavailable.</strong> {p.error}
              <br />
              Check that <code>podman info</code> works, then select Refresh. If needed, install Podman with <code>sudo apt install podman</code> or{" "}
              <code>sudo dnf install podman</code>.
            </span>
          </div>
        )}
        <Row title="Runtime image" desc={<span className="mono">{p.imageTag}</span>}>
          <div className="row">
            <span className={`pill ${p.checking ? "" : p.imageReady ? "ok" : "warn"}`}>
              {p.checking ? "Checking…" : building ? "Building…" : p.imageReady ? "built" : "not built yet"}
            </span>
            <button
              className="btn sm"
              disabled={!p.available || busy || building}
              onClick={async () => {
                setBusy(true);
                await call("app:buildImage", undefined, "Build failed");
                setBusy(false);
              }}
            >
              {busy || building ? <Spinner /> : <RefreshCw size={14} />} {p.imageReady ? "Rebuild" : "Build now"}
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

function AutomaticCleanup({ profileId, name }: { profileId: string; name: string }) {
  const settings = useApp((st) => st.state?.settings.cleanupByProfile);
  const saved = settings && Object.hasOwn(settings, profileId) ? settings[profileId]! : DEFAULT_CLEANUP;
  const [draft, setDraft] = useState<CleanupSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const next = draft ?? saved;
  const valid = validInterval(next.archiveHours) && validInterval(next.deleteDays);
  const dirty = (Object.keys(next) as (keyof CleanupSettings)[]).some((k) => next[k] !== saved[k]);

  const save = async () => {
    if (!valid || !dirty || saving) return;
    if (next.autoDelete && (!saved.autoDelete || next.deleteDays < saved.deleteDays)) {
      const days = next.deleteDays === 1 ? "1 day" : next.deleteDays + " days";
      if (
        !(await confirmDialog({
          title: "Delete stopped containers automatically?",
          message: `Pico will check ${name} now and every 15 minutes while this profile is active. Containers already inactive and stopped for ${days} may be deleted immediately.\n\nFiles and software stored only in a container will be lost. Pico keeps the session, workspace, linked folders and persistent tools. Pin a session to protect its container.`,
          confirmLabel: saved.autoDelete ? "Shorten deletion interval" : "Enable automatic deletion",
          danger: true,
        }))
      )
        return;
    }
    setSaving(true);
    try {
      if (await call("app:setSettings", { cleanupByProfile: { [profileId]: next } }, "Could not save cleanup settings")) setDraft(null);
    } finally {
      setSaving(false);
    }
  };
  const rule = (field: "archiveHours" | "deleteDays", title: string, desc: string) => {
    const enabled = field === "archiveHours" ? "autoArchive" : "autoDelete";
    const unit = field === "archiveHours" ? "hour" : "day";
    return (
      <Row title={title} desc={desc}>
        <div className="row cleanup-rule">
          <label className="row">
            After
            <input
              className="input sm"
              type="number"
              min={1}
              max={99999}
              aria-label={title + " after (" + unit + "s)"}
              aria-invalid={!validInterval(next[field])}
              disabled={saving}
              value={Number.isNaN(next[field]) ? "" : next[field]}
              onChange={(e) => setDraft({ ...next, [field]: e.currentTarget.valueAsNumber })}
            />
            {unit + (next[field] === 1 ? "" : "s")}
          </label>
          <Toggle label={title} disabled={saving} on={next[enabled]} onChange={(value) => setDraft({ ...next, [enabled]: value })} />
        </div>
      </Row>
    );
  };
  return (
    <div className="card">
      <h3>Automatic cleanup</h3>
      <p className="sub cleanup-description">
        Pico checks <strong>{name}</strong> every 15 minutes while this profile is active. It skips open or pinned sessions, drafts and ongoing work. Reading a
        session leaves both timers unchanged.
      </p>
      {rule("archiveHours", "Archive inactive sessions", "Move stopped sessions to Archived. Unarchive one to start its timer again.")}
      {rule(
        "deleteDays",
        "Delete stopped containers",
        "Remove files and software stored only in the container. Pico keeps the session and workspace and recreates the container when pi starts.",
      )}
      {!valid && (
        <p className="banner danger" role="alert">
          Enter a whole number from 1 to 99,999 for each interval.
        </p>
      )}
      {dirty && (
        <div className="row wrap settings-actions">
          <button className="btn sm" disabled={saving} onClick={() => setDraft(null)}>
            Cancel
          </button>
          <button className="btn sm primary" disabled={!valid || saving} onClick={() => void save()}>
            Save cleanup settings
          </button>
        </div>
      )}
    </div>
  );
}

function Sessions() {
  const s = useApp((st) => st.state?.settings);
  const profile = useApp((st) => st.state?.activeProfile);
  const update = useApp((st) => st.updateSettings);
  if (!s) return null;
  return (
    <>
      <div className="card">
        <Row
          title="Start pi"
          desc={
            s.sessionStartup === "on-demand"
              ? "Browse without starting pi. Send a message, run a command, open Terminal or press Start when you’re ready."
              : "Start pi and its container when you open a conversation. Archived sessions stay stopped."
          }
        >
          <select
            className="select sm"
            aria-label="Start pi"
            value={s.sessionStartup}
            onChange={(e) => void update({ sessionStartup: e.target.value as typeof s.sessionStartup })}
          >
            <option value="on-demand">On demand</option>
            <option value="on-open">When opening a session</option>
          </select>
        </Row>
        <Row title="While the agent works" desc="Enter uses this delivery mode. Alt+Enter uses the other one.">
          <select
            className="select sm"
            aria-label="Default delivery"
            value={s.delivery}
            onChange={(e) => void update({ delivery: e.target.value === "steer" ? "steer" : "followUp" })}
          >
            <option value="steer">Steer after tools</option>
            <option value="followUp">Follow up after turn</option>
          </select>
        </Row>
        <Row
          title="Keep text stashes after closing"
          desc="Save stashed text in the portable session folder as plain text. Turning this off removes saved copies in available profiles. Images stay in memory."
        >
          <Toggle
            label="Keep text stashes after closing"
            on={s.persistStashes}
            onChange={(persistStashes) =>
              void update({ persistStashes }).catch((e) => toast("error", "Stash setting unchanged", "Some files may still be on disk. " + e.message))
            }
          />
        </Row>
        <Row
          title="Allow host sessions"
          desc="Host sessions run commands and extensions directly on this computer. Without Podman, extension installs can also run here. Pi updates always require Podman. Turning this off leaves existing sessions running until you stop them."
        >
          <Toggle label="Allow host sessions" on={s.allowHostSessions} onChange={(v) => void update({ allowHostSessions: v })} />
        </Row>
        <Row title="Desktop notifications" desc="Notify when a background session finishes or needs your input.">
          <Toggle label="Desktop notifications" on={s.notifyOnFinish} onChange={(v) => void update({ notifyOnFinish: v })} />
        </Row>
        <Row
          title="Keep awake during turns"
          desc={
            <>
              Ask the computer to stay awake while pi works. The screen can still lock and turn off.
              {s.keepAwake === "always" && " Long turns can drain the battery."}
              {s.keepAwake !== "off" && (
                <>
                  <br />
                  On KDE, set the lid action to Lock screen in Power Management to work with the lid closed.
                </>
              )}
            </>
          }
        >
          <select
            className="select sm"
            aria-label="Keep awake during turns"
            value={s.keepAwake}
            onChange={(e) => void update({ keepAwake: e.target.value as typeof s.keepAwake })}
          >
            <option value="ac">When plugged in</option>
            <option value="always">Also on battery</option>
            <option value="off">Off</option>
          </select>
        </Row>
      </div>
      {profile && <AutomaticCompaction key={"compaction-" + profile.id} profileId={profile.id} name={profile.name} />}
      {profile && <AutomaticCleanup key={profile.id} profileId={profile.id} name={profile.name} />}
    </>
  );
}

function McpSettings() {
  const sessions = useApp((s) => s.sessions);
  const [id, select] = useState("");
  const selected = sessions.find((s) => s.id === id && s.runtime === "container" && !s.archived);
  return (
    <>
      <div className="row wrap mcp-scope">
        <label htmlFor="mcp-scope">Settings for</label>
        <select className="select grow" id="mcp-scope" value={selected?.id ?? ""} onChange={(e) => select(e.target.value)}>
          <option value="">Profile defaults</option>
          {sessions
            .filter((s) => s.runtime === "container" && !s.archived)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} · {s.status}
              </option>
            ))}
        </select>
      </div>
      <PermissionTreeEditor key={selected?.id ?? "profile"} sessionId={selected?.id ?? null} mcpOnly />
    </>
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
        <div className="page" key={cur}>
          <div className="page-inner">
            <h2 className="view-title">{title}</h2>
            {cur === "appearance" && <Appearance />}
            {cur === "providers" && <Providers key={profileId} profileId={profileId!} />}
            {cur === "runtime" && <Runtime />}
            {cur === "containers" && <Containers />}
            {cur === "templates" && <TemplateSettings key={profileId} />}
            {cur === "skills" && <SkillLibrary key={profileId} />}
            {cur === "mcp" && <McpSettings key={profileId} />}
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
            {cur === "shortcuts" && <Shortcuts />}
            {cur === "about" && <About />}
          </div>
        </div>
      </div>
    </>
  );
}

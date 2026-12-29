import { Box, CheckCircle2, Circle, Cpu, KeyRound, Plus } from "lucide-react";
import { useApp } from "../../stores/app";
import { useUi } from "../../stores/ui";
import { Logo } from "../../components/primitives";
import { SidebarToggle } from "../sidebar/Sidebar";
import { newSession, useSessionAction } from "../../lib/session-setup";
import "./welcome.css";

export function Welcome() {
  const state = useApp((s) => s.state);
  const sessions = useApp((s) => s.sessions);
  const navigate = useUi((u) => u.navigate);
  const models = useApp((s) => s.models);
  const action = useSessionAction();
  const building = useUi((u) => u.tasks.some((task) => task.id === "image-build" && task.state === "running"));
  if (!state) return null;
  const unverified = state.unverifiedContainers?.length === 0;
  const hasModel = models === "ready" && state.podman.available && !!state.runtime.activeVersion;
  const steps = [
    {
      done: state.podman.available && !unverified,
      label: "Podman",
      hint: state.podman.checking
        ? "Checking Podman…"
        : state.podman.available
          ? unverified
            ? "Container status unknown. Use Retry above."
            : `Available · v${state.podman.version ?? "?"}`
          : (state.podman.error ?? "Install podman for isolated sessions"),
      icon: <Box size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "containers" }),
    },
    {
      done: !!state.runtime.activeVersion,
      label: "pi runtime",
      hint: state.runtime.activeVersion ? `pi ${state.runtime.activeVersion}` : "Check tar and free space, restart pico or install pi from Settings",
      icon: <Cpu size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "runtime" }),
    },
    {
      done: hasModel,
      label: "Model provider",
      hint:
        !state.podman.available || !state.runtime.activeVersion
          ? "Checked once Podman and pi are ready"
          : models === "checking"
            ? "Checking providers…"
            : models === "unknown"
              ? "Could not check models. Open Providers & models to review setup."
              : hasModel
                ? "Ready"
                : "Add an API key, sign in, or configure a local endpoint",
      icon: <KeyRound size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "providers" }),
    },
    {
      done: state.podman.imageReady,
      label: "Container image",
      hint: state.podman.checking
        ? "Checking container image…"
        : state.podman.imageReady
          ? "Ready"
          : building
            ? "Building now. You can continue setting up pico."
            : "Setup downloads and builds the image automatically when needed.",
      icon: <Box size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "containers" }),
    },
  ];
  return (
    <>
      <div className="page-head" style={{ borderBottom: "none" }}>
        <SidebarToggle />
      </div>
      <div className="page">
        <div className="welcome">
          <Logo size={72} />
          <h1>Welcome to pico</h1>
          <p className="muted">A home for the pi coding agent — sandboxed sessions, native permissions and the original terminal, one click away.</p>
          <button className="btn primary welcome-cta" disabled={action.checking} onClick={() => void newSession()}>
            <Plus size={18} /> {action.label}
          </button>
          <div className="checklist">
            {steps.map((s) => (
              <button key={s.label} className={`check${s.done ? " done" : ""}`} onClick={s.go}>
                {s.done ? <CheckCircle2 size={18} className="ok-text" /> : <Circle size={18} className="muted" />}
                <span className="check-icon">{s.icon}</span>
                <span className="grow">
                  <b>{s.label}</b>
                  <span className="muted">{s.hint}</span>
                </span>
              </button>
            ))}
          </div>
          {sessions.length > 0 && <p className="muted">You can also open an existing session from the sidebar.</p>}
        </div>
      </div>
    </>
  );
}

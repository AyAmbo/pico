import { useEffect, useState } from "react";
import { Box, CheckCircle2, Circle, Cpu, KeyRound, Plus } from "lucide-react";
import type { ProviderInfo } from "@shared/ipc";
import { invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useUi } from "../../stores/ui";
import { Logo } from "../../components/primitives";
import { SidebarToggle } from "../sidebar/Sidebar";
import { newSession } from "../../App";
import "./welcome.css";

export function Welcome() {
  const state = useApp((s) => s.state);
  const sessions = useApp((s) => s.sessions);
  const navigate = useUi((u) => u.navigate);
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  useEffect(() => {
    void invoke("providers:list", undefined)
      .then(setProviders)
      .catch(() => setProviders([]));
  }, [state?.activeProfile?.id]);
  if (!state) return null;
  const hasModel = (providers ?? []).some((p) => p.modelCount > 0);
  const steps = [
    {
      done: state.podman.available,
      label: "Podman available",
      hint: state.podman.checking
        ? "Checking Podman…"
        : state.podman.available
          ? `v${state.podman.version}`
          : (state.podman.error ?? "Install podman for isolated sessions"),
      icon: <Box size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "containers" }),
    },
    {
      done: !!state.runtime.activeVersion,
      label: "pi runtime installed",
      hint: state.runtime.activeVersion ? `pi ${state.runtime.activeVersion}` : "Check tar and free space, restart pico or install pi from Settings",
      icon: <Cpu size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "runtime" }),
    },
    {
      done: hasModel,
      label: "A model provider configured",
      hint: !providers ? "Checking providers…" : hasModel ? "Ready" : "Add an API key, sign in, or configure a local endpoint",
      icon: <KeyRound size={16} />,
      go: () => navigate({ kind: "page", page: "settings", section: "providers" }),
    },
    {
      done: state.podman.imageReady,
      label: "Container image built",
      hint: state.podman.checking
        ? "Checking container image…"
        : state.podman.imageReady
          ? "Ready"
          : "Built automatically with your first session (needs internet once)",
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
          <button className="btn primary welcome-cta" onClick={() => void newSession()}>
            <Plus size={18} /> New session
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
          {sessions.length > 0 && <p className="muted">or pick one of your {sessions.filter((s) => !s.archived).length} sessions from the sidebar.</p>}
        </div>
      </div>
    </>
  );
}

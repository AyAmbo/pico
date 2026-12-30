import { useEffect } from "react";
import type { SessionSummary } from "@shared/types";
import { useApp } from "../stores/app";
import { useUi } from "../stores/ui";
import { call, invoke } from "./api";

export function canStartPi(s: SessionSummary) {
  return (
    s.driver === "none" &&
    !s.archived &&
    s.hostApproved &&
    !s.branchRecoveryAvailable &&
    (s.status === "stopped" || s.status === "interrupted" || s.status === "finished")
  );
}

/** Only an explicit switch to Terminal is a launch request. Restoring a tab is passive. */
export function chooseView(id: string, mode: "chat" | "terminal") {
  const ui = useUi.getState();
  ui.setSessionTab(id, "chat");
  ui.setViewMode(id, mode);
  const { sessions, state } = useApp.getState();
  const session = sessions.find((s) => s.id === id);
  if (mode === "terminal" && session && canStartPi(session) && state?.runtime.activeVersion) {
    void invoke("session:start", { sessionId: id }).catch(() => undefined); // Terminal shows the startup error and Retry.
  }
}

// The provider editor already requests an inventory. Reuse its result while it is open.
export function useSetupCheck() {
  const profile = useApp((s) => s.state?.activeProfile?.id);
  const runtime = useApp((s) => s.state?.runtime.activeVersion);
  const podman = useApp((s) => s.state?.podman.available);
  const first = useApp((s) => !s.sessions.length);
  const home = useUi((u) => u.route.kind === "home");
  const editing = useUi((u) => u.route.kind === "page" && u.route.page === "settings" && u.route.section === "providers");
  const check = (home || first) && !editing;
  useEffect(() => {
    if (!profile || !runtime || !podman || !check) return;
    let active = true;
    useApp.setState({ models: "checking" });
    void invoke("providers:models", undefined).then(
      (list) => {
        if (active) useApp.setState({ models: list.length ? "ready" : "missing" });
      },
      () => {
        if (active) useApp.setState({ models: "unknown" });
      },
    );
    return () => {
      active = false;
    };
  }, [check, profile, runtime, podman]);
}

const actions = {
  checking: { label: "Checking setup…", section: null },
  runtime: { label: "Install pi", section: "runtime" },
  recovery: { label: "Check containers", section: null },
  containers: { label: "Set up Podman", section: "containers" },
  image: { label: "Check image build", section: "containers" },
  providers: { label: "Connect a model", section: "providers" },
  ready: { label: "New session", section: null },
} as const;

export function useSessionAction() {
  const action = useApp(sessionAction);
  return { ...action, checking: action === actions.checking };
}

function sessionAction({ state, sessions, models }: ReturnType<typeof useApp.getState>) {
  if (!state || state.podman.checking) return actions.checking;
  if (!state.podman.available) return actions.containers;
  if (state.unverifiedContainers?.length === 0) return actions.recovery;
  if (!state.runtime.activeVersion) return actions.runtime;
  if (!sessions.length) {
    if (models === "checking") return actions.checking;
    if (models === "missing") return actions.providers;
    if (models === "unknown" && !state.podman.imageReady) return actions.image;
  }
  return actions.ready;
}

export async function createSession(runtime?: "container" | "host", templateId?: string) {
  const app = useApp.getState();
  const action = runtime === "host" ? (app.state?.runtime.activeVersion ? actions.ready : actions.runtime) : sessionAction(app);
  if (action === actions.recovery) useUi.getState().navigate({ kind: "page", page: "containers" });
  if (action.section) useUi.getState().navigate({ kind: "page", page: "settings", section: action.section });
  if (action !== actions.ready) return;
  return call("sessions:create", { runtime, templateId }, "Could not create session");
}

export async function newSession(runtime?: "container" | "host", templateId?: string) {
  const s = await createSession(runtime, templateId);
  if (s) {
    useUi.getState().navigate({ kind: "session", id: s.id });
    useUi.getState().focusComposer();
  }
}

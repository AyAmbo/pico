import { useEffect, useRef } from "react";
import { family } from "../../lib/theme";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { Spinner } from "../../components/primitives";
import type { SessionSummary } from "@shared/types";
import { call, invoke, on } from "../../lib/api";
import { terminalLinks } from "../../lib/web-links";
import { useApp } from "../../stores/app";
import { useUi } from "../../stores/ui";
import { useChatSession } from "../../stores/chat";
import { RuntimeError } from "../session/RuntimeError";
import { BranchRecovery } from "../session/BranchRecovery";
import "./terminal.css";

function termTheme(dark: boolean) {
  const css = getComputedStyle(document.documentElement);
  const bg = css.getPropertyValue("--bg").trim() || (dark ? "#000000" : "#ffffff");
  const accent = css.getPropertyValue("--accent").trim();
  return dark
    ? {
        background: bg,
        foreground: "#e8e8e8",
        cursor: accent,
        cursorAccent: bg,
        selectionBackground: accent + "55",
        black: "#1c1c1c",
        brightBlack: "#5c5c5c",
        yellow: "#ffb347",
        brightYellow: "#ffc966",
      }
    : {
        background: bg,
        foreground: "#1b1b1b",
        cursor: accent,
        cursorAccent: bg,
        selectionBackground: accent + "44",
        black: "#1b1b1b",
        white: "#bdbdbd",
        brightWhite: "#8a8a8a",
        yellow: "#b26a00",
        brightYellow: "#c47a00",
      };
}

function XTerm({ sessionId }: { sessionId: string }) {
  const host = useRef<HTMLDivElement>(null);

  const termRef = useRef<Terminal | null>(null);
  const pending = useChatSession(sessionId)?.pendingUi.length ?? 0;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const dark = document.documentElement.dataset.theme !== "light";
    const term = new Terminal({
      linkHandler: terminalLinks,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      fontSize: 13.5,
      lineHeight: 1.15,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: termTheme(dark),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon(terminalLinks.activate));
    term.open(el);
    termRef.current = term;
    const viewId = crypto.randomUUID();
    const dispatch = { sessionId, viewId };
    const update = (event?: Event) => {
      const a = (event as CustomEvent<import("@shared/appearance").Appearance> | undefined)?.detail ?? useApp.getState().state!.settings.appearance;
      term.options.theme = termTheme(document.documentElement.dataset.theme !== "light");
      term.options.fontFamily = family(a.terminalFont, getComputedStyle(document.documentElement).getPropertyValue("--mono"));
      term.options.fontSize = a.terminalSize;
      fit.fit();
    };
    window.addEventListener("pico-theme", update);
    const offData = on("terminal:data", (frame) => {
      if (frame.sessionId === sessionId && frame.viewId === viewId) term.write(frame.data);
    });
    const input = term.onData((data) => void invoke("terminal:input", { ...dispatch, data }).catch(() => undefined));
    const resize = term.onResize(({ cols, rows }) => void invoke("terminal:resize", { ...dispatch, cols, rows }).catch(() => undefined));
    void invoke("terminal:visible", { ...dispatch, visible: true }).catch(() => undefined);
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(el);
    update();
    return () => {
      window.removeEventListener("pico-theme", update);
      ro.disconnect();
      offData();
      input.dispose();
      resize.dispose();
      term.dispose();
      termRef.current = null;
      void invoke("terminal:visible", { ...dispatch, visible: false }).catch(() => undefined);
    };
  }, [sessionId]);

  useEffect(() => {
    if (!pending) termRef.current?.focus();
  }, [pending, sessionId]);

  return (
    <div className="term-wrap">
      <div className="term-host" ref={host} />
    </div>
  );
}

export function TerminalView({ session }: { session: SessionSummary }) {
  const setViewMode = useUi((u) => u.setViewMode);
  const sessionId = session.id;
  const chat = useChatSession(sessionId);
  const initializing = session.status === "starting";
  if (session.status === "paused")
    return (
      <div className="term-placeholder">
        <p>Resume pi to see the live terminal.</p>
        <button className="btn primary" onClick={() => void call("session:resume", { sessionId }, "Could not resume pi")}>
          Resume
        </button>
      </div>
    );
  if (session.driver === "shared" && (!initializing || chat?.live.terminalDialog)) {
    return (
      <div className="terminal-view">
        <XTerm key={sessionId} sessionId={sessionId} />
      </div>
    );
  }
  return (
    <div className="terminal-view">
      <div className="term-placeholder">
        {session.archived ? (
          <p>Unarchive this session to start pi.</p>
        ) : session.branchRecoveryAvailable && session.hostApproved ? (
          <BranchRecovery session={session} />
        ) : initializing ? (
          <>
            <Spinner />
            <span>Starting pi…</span>
          </>
        ) : (session.status === "error" || session.status === "unknown") && session.statusDetail && session.hostApproved ? (
          <RuntimeError session={session} key={session.statusDetail} />
        ) : session.status === "unknown" ? (
          <p>Container status unknown</p>
        ) : session.hostApproved ? (
          <>
            <h3>{session.status === "error" ? "Could not open pi" : "pi is stopped"}</h3>
            {session.statusDetail && <p className="muted">{session.statusDetail}</p>}
            <button className="btn primary" onClick={() => void call("session:start", { sessionId }, "Could not start pi")}>
              Start pi
            </button>
          </>
        ) : (
          <p>Approve this host session in Chat before starting pi.</p>
        )}
        <button className="btn" onClick={() => setViewMode(sessionId, "chat")}>
          View chat
        </button>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { MessageSquare, SquareTerminal } from "lucide-react";
import type { SessionSummary } from "@shared/types";
import { call, invoke, on } from "../../lib/api";
import { useApp } from "../../stores/app";
import { useUi } from "../../stores/ui";
import { useChat } from "../../stores/chat";
import { BranchRecovery } from "../session/BranchRecovery";
import "./terminal.css";

function termTheme(dark: boolean) {
  const css = getComputedStyle(document.documentElement);
  const bg = css.getPropertyValue("--bg").trim() || (dark ? "#000000" : "#ffffff");
  return dark
    ? {
        background: bg,
        foreground: "#e8e8e8",
        cursor: "#ff7a1a",
        cursorAccent: bg,
        selectionBackground: "#ff7a1a55",
        black: "#1c1c1c",
        brightBlack: "#5c5c5c",
        yellow: "#ffb347",
        brightYellow: "#ffc966",
      }
    : {
        background: bg,
        foreground: "#1b1b1b",
        cursor: "#e8650a",
        cursorAccent: bg,
        selectionBackground: "#ff7a1a44",
        black: "#1b1b1b",
        white: "#bdbdbd",
        brightWhite: "#8a8a8a",
        yellow: "#b26a00",
        brightYellow: "#c47a00",
      };
}

function XTerm({ sessionId }: { sessionId: string }) {
  const host = useRef<HTMLDivElement>(null);
  const settings = useApp((s) => s.state?.settings);
  const termRef = useRef<Terminal | null>(null);
  const [exited, setExited] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const dark = document.documentElement.dataset.theme !== "light";
    const term = new Terminal({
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
    term.loadAddon(new WebLinksAddon((_e, url) => void invoke("app:openExternal", { url })));
    term.open(el);
    termRef.current = term;
    const doFit = () => {
      try {
        fit.fit();
        void invoke("pty:resize", { sessionId, cols: term.cols, rows: term.rows });
      } catch {
        /* hidden */
      }
    };
    // Force a full redraw of pi's TUI after (re)mounting: wiggle the size.
    requestAnimationFrame(() => {
      doFit();
      void invoke("pty:resize", { sessionId, cols: Math.max(20, term.cols - 1), rows: term.rows }).then(() => setTimeout(doFit, 60));
    });
    const ro = new ResizeObserver(() => doFit());
    ro.observe(el);
    // Replay recent output, then live chunks after the history's end offset (no gaps, no duplicates).
    let historyEnd: number | null = null;
    const early: { data: string; end: number }[] = [];
    const writeChunk = (c: { data: string; end: number }) => {
      if (historyEnd == null) return void early.push(c);
      const start = c.end - c.data.length;
      if (c.end <= historyEnd) return;
      term.write(start < historyEnd ? c.data.slice(historyEnd - start) : c.data);
    };
    const offData = on("pty:data", (d) => d.sessionId === sessionId && writeChunk(d));
    void invoke("pty:history", { sessionId }).then((h) => {
      if (termRef.current !== term) return;
      if (h.data) term.write(h.data);
      historyEnd = h.end;
      for (const c of early.splice(0)) writeChunk(c);
    });
    const offExit = on("pty:exit", (d) => d.sessionId === sessionId && setExited(d.code));
    const disp = term.onData((data) => void invoke("pty:write", { sessionId, data }));
    term.focus();
    return () => {
      ro.disconnect();
      offData();
      offExit();
      disp.dispose();
      term.dispose();
      termRef.current = null;
    };
  }, [sessionId]);

  useEffect(() => {
    const t = termRef.current;
    if (t) t.options.theme = termTheme(document.documentElement.dataset.theme !== "light");
  }, [settings?.theme, settings?.darkShade, settings?.lightShade]);

  return (
    <div className="term-wrap">
      <div className="term-host" ref={host} />
      {exited !== undefined && <div className="term-exit">pi exited{exited != null ? ` (code ${exited})` : ""}.</div>}
    </div>
  );
}

export function TerminalView({ session }: { session: SessionSummary }) {
  const setViewMode = useUi((u) => u.setViewMode);
  const busy = session.status === "running" || session.status === "waiting";
  if (session.branchRecoveryAvailable && session.hostApproved) {
    return (
      <div className="terminal-view">
        <div className="term-placeholder">
          <h3>Choose how to reopen this session</h3>
          <BranchRecovery session={session} />
          <button className="btn" onClick={() => setViewMode(session.id, "chat")}>
            View chat history
          </button>
        </div>
      </div>
    );
  }
  if (session.driver === "tty") {
    return (
      <div className="terminal-view">
        <XTerm key={session.id} sessionId={session.id} />
        <div className="term-bar">
          <SquareTerminal size={14} />
          <span className="grow">Original pi terminal UI · same transcript as the chat</span>
          <button
            className="btn xs"
            disabled={busy}
            title={busy ? "Wait for the agent to finish (or stop it)" : undefined}
            onClick={async () => {
              const r = await call("session:takeControl", { sessionId: session.id, driver: "rpc" }, "Could not switch");
              if (r?.ok) setViewMode(session.id, "chat");
            }}
          >
            <MessageSquare size={13} /> Back to chat control
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="terminal-view">
      <div className="term-placeholder">
        <SquareTerminal size={36} className="muted" />
        <h3>Open the original pi terminal</h3>
        <p className="muted">
          The terminal runs the real pi TUI on this session&apos;s transcript{session.runtime === "container" ? " inside the session container" : ""}. While the
          terminal is in control, the chat shows a read-only mirror.
        </p>
        {busy && <p className="warn-text">The agent is working in the chat. Opening the terminal interrupts the current run (the transcript is kept).</p>}
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="btn" onClick={() => setViewMode(session.id, "chat")}>
            Stay in chat
          </button>
          <button
            className="btn primary"
            disabled={session.status === "paused"}
            onClick={async () => {
              if (busy) {
                // One driver owns pi at a time: stop the chat run, keep queued text in the composer.
                const r = await call("session:abort", { sessionId: session.id }, "Stop failed");
                if (r?.restored.length) useChat.getState().appendToEditor(session.id, r.restored.join("\n"));
              }
              await call("session:takeControl", { sessionId: session.id, driver: "tty" }, "Could not start the terminal");
            }}
          >
            <SquareTerminal size={15} /> {busy ? "Interrupt & open in terminal" : "Open in terminal"}
          </button>
        </div>
      </div>
    </div>
  );
}

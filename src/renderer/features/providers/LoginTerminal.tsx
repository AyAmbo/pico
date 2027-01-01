import { useState, useRef, useEffect } from "react";
import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { invoke, on } from "../../lib/api";
import { terminalLinks } from "../../lib/web-links";
import { Modal } from "../../components/primitives";

export function LoginTerminal({ provider, profileId, onClose }: { profileId: string; provider: string; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const term = new Terminal({
      linkHandler: terminalLinks,
      fontSize: 13,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--mono"),
      theme: { background: getComputedStyle(document.documentElement).getPropertyValue("--code-bg").trim() },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon(terminalLinks.activate));
    term.open(el);
    const offD = on("login:data", (d) => term.write(d.data));
    const offE = on("login:exit", (d) => {
      setDone(d.code ?? 0);
      setError(d.error ?? null);
    });
    const disp = term.onData((d) => void invoke("login:write", { data: d }));
    void invoke("providers:loginTerminal", { profileId, provider })
      .then(() => {
        fit.fit();
        void invoke("login:resize", { cols: term.cols, rows: term.rows });
      })
      .catch((err) => {
        setDone(1);
        setError((err as Error).message);
      });
    term.focus();
    return () => {
      offD();
      offE();
      disp.dispose();
      term.dispose();
      void invoke("login:close", undefined);
    };
  }, [provider, profileId]);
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

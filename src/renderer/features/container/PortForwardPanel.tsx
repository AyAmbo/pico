import { useState, type FormEvent } from "react";
import { Copy, ExternalLink, Network, Plus, RefreshCw, X } from "lucide-react";
import type { ContainerInfo } from "@shared/ipc";
import { isTcpPort, MAX_PORT_FORWARDS } from "@shared/ports";
import type { SessionSummary } from "@shared/types";
import { copyText, invoke } from "../../lib/api";
import { toast } from "../../stores/ui";

export function PortForwardPanel({ session, info, refresh }: { session: SessionSummary; info: ContainerInfo | null; refresh: () => Promise<void> }) {
  const forwards = info?.portForwards ?? session.portForwards.map((port) => ({ ...port, boundPort: null, error: undefined }));
  const [container, setContainer] = useState("");
  const [host, setHost] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async (containerPort: number, hostPort?: number | null) => {
    setSaving(true);
    try {
      await invoke("session:setPortForward", { sessionId: session.id, containerPort, hostPort });
      return true;
    } catch (error) {
      toast("error", "Could not change port forwarding", (error as Error).message);
      return false;
    } finally {
      await refresh();
      setSaving(false);
    }
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    const containerPort = Number(container);
    const hostPort = host.trim() ? Number(host) : null;
    if (!isTcpPort(containerPort) || (hostPort !== null && !isTcpPort(hostPort))) {
      toast("error", "Enter a TCP port from 1 to 65535");
      return;
    }
    if (forwards.some((port) => port.containerPort === containerPort)) {
      toast("error", `Container port ${containerPort} already has a forward`);
      return;
    }
    if (await save(containerPort, hostPort)) {
      setContainer("");
      setHost("");
    }
  };

  return (
    <section className="card port-forwards" aria-label="Port forwarding">
      <div className="row">
        <Network size={16} className="accent-text" />
        <h3>Port forwarding</h3>
      </div>
      <p className="sub">Forward a TCP port to this computer. Use the container port your web server is listening on.</p>
      {forwards.map((port) => {
        const url = port.boundPort === null ? null : `http://127.0.0.1:${port.boundPort}`;
        const canOpen = info?.state === "running" && url !== null;
        return (
          <div className="port-forward-row" key={port.containerPort}>
            <span className="mono">Container {port.containerPort}/tcp</span>
            <div className="grow">
              {canOpen ? (
                <a
                  className="port-forward-url mono"
                  href={url}
                  onClick={(event) => {
                    event.preventDefault();
                    void invoke("app:openExternal", { url });
                  }}
                >
                  {url} <ExternalLink size={12} />
                </a>
              ) : (
                <span className={port.error ? "port-forward-error" : "muted"}>
                  {port.error ??
                    (info?.state === "paused"
                      ? "Container paused"
                      : port.hostPort
                        ? `Local port ${port.hostPort} when started`
                        : "Available when the container starts")}
                </span>
              )}
            </div>
            <div className="row">
              {canOpen && (
                <button className="icon-btn sm" aria-label={`Copy URL for port ${port.containerPort}`} onClick={() => void copyText(url)}>
                  <Copy size={14} />
                </button>
              )}
              {port.error && (
                <button
                  className="icon-btn sm"
                  aria-label={`Retry port ${port.containerPort}`}
                  disabled={saving}
                  onClick={() => void save(port.containerPort, port.hostPort)}
                >
                  <RefreshCw size={14} />
                </button>
              )}
              <button
                className="icon-btn sm"
                aria-label={`Remove forward for port ${port.containerPort}`}
                disabled={saving}
                onClick={() => void save(port.containerPort)}
              >
                <X size={14} />
              </button>
            </div>
          </div>
        );
      })}
      <form className="row wrap port-forward-form" onSubmit={(event) => void add(event)}>
        <label className="field">
          <span>Container port</span>
          <input
            className="input sm"
            required
            type="number"
            min={1}
            max={65535}
            value={container}
            placeholder="3000"
            onChange={(event) => setContainer(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Local port</span>
          <input
            className="input sm"
            type="number"
            min={1}
            max={65535}
            value={host}
            placeholder="Automatic"
            onChange={(event) => setHost(event.target.value)}
          />
        </label>
        <button className="btn sm" type="submit" disabled={saving || forwards.length >= MAX_PORT_FORWARDS}>
          <Plus size={14} /> Add forward
        </button>
      </form>
      <span className="hint">Leave the local port blank to pick a free port. Forwards listen only on localhost.</span>
    </section>
  );
}

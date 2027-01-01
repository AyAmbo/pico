import { useEffect, useState } from "react";
import { create } from "zustand";
import type { FileRoot, SessionSummary } from "@shared/types";
import { call } from "../../lib/api";
import { useUi } from "../../stores/ui";
import { Modal } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
export const useCopy = create<{ source?: SessionSummary }>(() => ({}));
export function SetupCopy() {
  const source = useCopy((s) => s.source);
  return source ? <Setup key={source.id} source={source} /> : null;
}
function Setup({ source }: { source: SessionSummary }) {
  const close = () => useCopy.setState({ source: undefined });
  const [options, set] = useState({ model: true, network: source.runtime === "container", template: !!source.template, tools: false });
  const [roots, load] = useState<FileRoot[]>([]),
    [checked, choose] = useState<string[]>([]),
    [busy, wait] = useState(false);
  useEffect(() => {
    void call("files:roots", { sessionId: source.id }).then((r) => load(r?.filter((f) => f.id !== "workspace" && !f.id.startsWith("shared-")) ?? []));
  }, [source.id]);
  async function create() {
    wait(true);
    try {
      const folders = roots.filter((f) => checked.includes(f.id)).map(({ id, hostPath, mode }) => ({ id, hostPath, mode }));
      if (
        folders.length &&
        !(await confirmDialog({
          title: "Share these folders?",
          message: folders.map((f) => f.hostPath + " · " + (f.mode === "rw" ? "Read and write" : "Read only")).join("\n"),
          confirmLabel: "Share folders",
        }))
      )
        return;
      const s = await call("sessions:create", { like: { id: source.id, ...options, folders } }, "Could not copy session setup");
      if (s) {
        close();
        useUi.getState().navigate({ kind: "session", id: s.id });
      }
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="New session like this"
      onClose={close}
      footer={
        <button className="btn primary" disabled={busy} onClick={() => void create()}>
          Create session
        </button>
      }
    >
      <p>
        Start an isolated session with an empty conversation and workspace. Choose what to reuse from <b>{source.title}</b>.
      </p>
      <div className="col" style={{ gap: 10 }}>
        {(["model", "template", "network", "tools"] as const).map((key) => (
          <label key={key} className="row">
            <input
              type="checkbox"
              checked={options[key]}
              disabled={(key === "template" && !source.template) || (key === "network" && source.runtime === "host")}
              onChange={(e) => set({ ...options, [key]: e.target.checked })}
            />
            {
              {
                model: "Model and thinking level",
                network: "Network rules and VPN",
                template: source.template?.name ?? "No pinned template",
                tools: "Tool decisions",
              }[key]
            }
          </label>
        ))}
        <div className="muted">Other settings use profile defaults. Ports, environment variables and session approvals stay behind.</div>
        <strong>Folder access · off by default</strong>
        {roots.map((f) => (
          <label key={f.id} className="row" style={{ overflowWrap: "anywhere" }}>
            <input
              type="checkbox"
              checked={checked.includes(f.id)}
              onChange={(e) => choose(e.target.checked ? [...checked, f.id] : checked.filter((id) => id !== f.id))}
            />
            {f.hostPath} · {f.mode === "rw" ? "Read and write" : "Read only"}
          </label>
        ))}
      </div>
    </Modal>
  );
}

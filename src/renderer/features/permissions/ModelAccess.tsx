import { useEffect, useState } from "react";
import type { SessionSummary, ModelAccess as Access, PiModel } from "@shared/types";
import { call } from "../../lib/api";

export function ModelAccess({ session }: { session: SessionSummary }) {
  const [models, setModels] = useState<PiModel[]>([]);
  const [busy, setBusy] = useState(false);
  const access = session.modelAccess ?? { mode: "current", additional: [] };
  const id = session.id;
  useEffect(() => {
    if (access.mode !== "selected") return;
    let active = true;
    void call("session:models", { sessionId: id }).then((list) => {
      if (active) setModels(list ?? []);
    });
    return () => {
      active = false;
    };
  }, [id, session.driver, access.mode]);
  const save = async (mode: Access["mode"], additional: string[] = []) => {
    setBusy(true);
    try {
      await call("session:modelAccess", { sessionId: id, access: { mode, additional } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="perm-section">
      <div className="perm-row">
        <div className="perm-label">
          <span>Model access</span>
          <span className="perm-desc">
            Applies to pi, extensions and subagents. Switching the primary model in pico changes access. All models includes future providers and may incur
            costs.
          </span>
        </div>
        <select className="select" aria-label="Model access" value={access.mode} disabled={busy} onChange={(e) => void save(e.target.value as Access["mode"])}>
          <option value="current">Current model only</option>
          <option value="selected">Current + selected</option>
          <option value="all">All profile models</option>
        </select>
      </div>
      {access.mode === "selected" && (
        <div style={{ maxHeight: "16em", overflowY: "auto" }}>
          {models.length === 0 && <div className="perm-empty">No additional models available.</div>}
          {models.map((m) => {
            const key = m.provider + "/" + m.id;
            return (
              <label className="perm-row" key={key}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={access.additional.includes(key)}
                  onChange={(e) => void save("selected", e.target.checked ? [...access.additional, key] : access.additional.filter((k) => k !== key))}
                />
                <div className="perm-label">
                  <span>{m.name ?? m.id}</span>
                  <span className="perm-desc">{key}</span>
                </div>
              </label>
            );
          })}
        </div>
      )}
    </section>
  );
}

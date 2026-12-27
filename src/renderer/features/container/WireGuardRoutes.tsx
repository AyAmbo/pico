import { useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import type { WireGuardProfile } from "@shared/types";
import { validateRoutes, type VpnRoute } from "@shared/vpn-routes";
import { call, invoke } from "../../lib/api";

type Draft = { profileId: string; text: string };
function forProfile(profile?: WireGuardProfile): Draft {
  return { profileId: profile?.id ?? "", text: profile?.allowedIPs.filter((n) => !n.endsWith("/0")).join(", ") ?? "" };
}

export function WireGuardRoutes({
  primary,
  profiles,
  add,
  value,
  save,
  reset,
}: {
  primary: WireGuardProfile;
  profiles: WireGuardProfile[];
  add: (list: WireGuardProfile[]) => void;
  value: VpnRoute[];
  save: (routes: VpnRoute[]) => Promise<void>;
  reset: ReactNode;
}) {
  const initial = value.map((r) => ({ profileId: r.profileId, text: r.networks.join(", ") }));
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify(rows) !== JSON.stringify(initial);
  const used = new Set([primary.id, ...rows.map((row) => row.profileId)]);
  const available = profiles.find((p) => !used.has(p.id));
  const update = (i: number, row: Draft) => setRows(rows.map((r, j) => (i === j ? row : r)));
  const pick = async () => {
    setBusy(true);
    try {
      const paths = await invoke("app:pickFiles", { title: "Import network configurations" });
      const list: WireGuardProfile[] = [];
      for (const path of paths) {
        const result = await call("container:importWireGuard", { path }, "Could not import WireGuard configuration");
        if (result) list.push(result);
      }
      if (list.length) {
        add(list);
        setRows((previous) => [...previous, ...list.map(forProfile)]);
      }
    } finally {
      setBusy(false);
    }
  };
  let error = "",
    routes: VpnRoute[] = [];
  try {
    routes = validateRoutes(
      primary,
      rows.map((row) => ({ profileId: row.profileId, networks: row.text.split(/[,\s]+/).filter(Boolean) })),
      profiles,
    );
  } catch (e) {
    error = (e as Error).message;
  }
  return (
    <section className={`field vpn-dns vpn-routes${reset ? " over" : ""}`} aria-label="Additional WireGuard tunnels">
      <div className="row wrap">
        <strong className="grow">Additional tunnels {reset}</strong>
        <button className="btn sm" disabled={busy} onClick={() => (available ? setRows([...rows, forProfile(available)]) : void pick())}>
          <Plus size={14} />
          Add tunnel
        </button>
        {available && (
          <button className="btn sm" disabled={busy} onClick={pick}>
            Import .conf files
          </button>
        )}
      </div>
      <span className="hint">
        Add one or more .conf files to send specific networks through other VPNs. The most specific route wins, even over direct LAN access. DNS uses the same
        routes.
      </span>
      {rows.map((row, i) => {
        const current = profiles.find((p) => p.id === row.profileId);
        return (
          <div key={i} className="vpn-route">
            <div className="row">
              <select
                aria-label={"Tunnel " + (i + 1)}
                className="input sm grow"
                value={row.profileId}
                onChange={(e) => update(i, forProfile(profiles.find((p) => p.id === e.target.value)))}
              >
                <option disabled value="">
                  Choose configuration
                </option>
                {row.profileId && !current && <option value={row.profileId}>Configuration missing</option>}
                {profiles.map((p) => (
                  <option key={p.id} value={p.id} disabled={used.has(p.id) && p.id !== row.profileId}>
                    {p.name}
                  </option>
                ))}
              </select>
              <button
                className="icon-btn sm"
                aria-label={"Remove tunnel " + (i + 1)}
                title="Remove from this setup"
                onClick={() => setRows(rows.filter((_, j) => i !== j))}
              >
                <X size={15} />
              </button>
            </div>
            {current && (
              <label className="field">
                Networks
                <input
                  className="input sm"
                  aria-label={"Tunnel " + (i + 1) + " networks"}
                  placeholder="10.20.0.0/16, 10.30.0.8/32"
                  value={row.text}
                  onChange={(e) => update(i, { ...row, text: e.target.value })}
                />
                <span className="hint">AllowedIPs · {current.allowedIPs.join(" · ")}</span>
              </label>
            )}
          </div>
        );
      })}
      {error && (
        <div className="banner warn" role="alert">
          {!available && rows.some((r) => !r.profileId) ? "Import another .conf file or remove the empty tunnel." : error}
        </div>
      )}
      {changed && (
        <div className="row wrap">
          <span className="hint grow">Applying routes can replace the container. Finish active work first.</span>
          <button className="btn sm" disabled={busy} onClick={() => setRows(initial)}>
            Cancel
          </button>
          <button
            className="btn sm primary"
            disabled={!!error || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await save(routes);
              } finally {
                setBusy(false);
              }
            }}
          >
            Apply routes
          </button>
        </div>
      )}
    </section>
  );
}

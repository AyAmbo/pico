import { useState, type ReactNode } from "react";
import { Activity, CheckCircle2, TriangleAlert } from "lucide-react";
import { connectionWarning, dnsServers, resolveDns, sanitizeDns, type ConnectionReport, type DnsChoice, type DnsSettings } from "@shared/wireguard";
import type { WireGuardProfile } from "@shared/types";
import type { ContainerInfo } from "@shared/ipc";
import { Spinner, Toggle } from "../../components/primitives";
import { call } from "../../lib/api";

const labels = { vpn: "VPN configuration", cloudflare: "Cloudflare", google: "Google", custom: "Custom" };

function Resolver({ title, choice, profile, change }: { title: string; choice: DnsChoice; profile: WireGuardProfile; change: (choice: DnsChoice) => void }) {
  const [custom, setCustom] = useState(choice.addresses?.join(", ") ?? "");
  const addresses = (text: string) => text.split(/[,\s]+/).filter(Boolean);
  return (
    <div className="field">
      <label htmlFor={title.replace(" ", "-")}>{title}</label>
      <select
        id={title.replace(" ", "-")}
        className="input sm"
        value={choice.provider}
        onChange={(e) => {
          const provider = e.target.value as DnsChoice["provider"];
          change(provider === "custom" ? { provider, addresses: addresses(custom) } : { provider });
        }}
      >
        {Object.entries(labels).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      {choice.provider === "custom" ? (
        <input
          className="input sm"
          aria-label={title + " addresses"}
          placeholder="IP addresses, comma separated"
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value);
            change({ provider: "custom", addresses: addresses(e.target.value) });
          }}
        />
      ) : (
        <span className="hint">
          {choice.provider === "vpn" && profile.defaultDns && "No DNS in file. Using "}
          {(choice.provider === "vpn" ? profile.dns : dnsServers(choice, profile)).join(" · ")}
        </span>
      )}
    </div>
  );
}

function Results({ report: r }: { report: ConnectionReport }) {
  const problem = connectionWarning(r);
  const result = (v: number | string) => (typeof v === "number" ? v + " ms" : v);
  return (
    <div className="dns-results" role="status">
      <div className={problem ? "banner warn" : "banner"}>
        {problem ? <TriangleAlert size={16} /> : <CheckCircle2 size={16} />}
        <span className="grow">{problem || "The VPN, internet and DNS checks passed."}</span>
      </div>
      <div className="dns-checks">
        <div>
          {r.peers ? "Primary handshake" : "VPN handshake"}
          <b>{r.handshakeAge === null ? "None" : r.handshakeAge + " s ago"}</b>
        </div>
        <div>
          Internet · TLS<b>{r.internet ? "Connected" : "Failed"}</b>
        </div>
        <div>
          Session DNS<b>{r.lookup ? "Resolved" : "Failed"}</b>
        </div>
      </div>
      {r.peers && (
        <>
          <b>Tunnel handshakes</b>
          {r.peers.map((peer, i) => (
            <div className="dns-result vpn-peer" key={i}>
              <div className="grow">
                <strong>{peer.name}</strong>
                <div className="hint">{peer.networks.join(" · ")}</div>
              </div>
              <span>{peer.handshakeAge === null ? "None yet" : peer.handshakeAge + " s ago"}</span>
            </div>
          ))}
        </>
      )}
      <div className="row wrap">
        <b className="grow">DNS servers</b>
        <span className="hint">Tested at {new Date(r.checkedAt).toLocaleTimeString()}</span>
      </div>
      {r.resolvers.map((row) => (
        <div key={row.address} className="dns-result">
          <div className="grow">
            <span className="mono">{row.address}</span>
            <div className="hint">
              {row.backup ? "Backup" : "Primary"} · {row.routed ? "VPN route" : "Route blocked"}
              {r.active.includes(row.address) && " · In resolver file"}
            </div>
          </div>
          <span>
            UDP <strong>{result(row.udp)}</strong>
          </span>
          <span>
            TCP <strong>{result(row.tcp)}</strong>
          </span>
        </div>
      ))}
    </div>
  );
}

export function WireGuardDns({
  sessionId,
  info,
  profile,
  value,
  reset,
  save,
}: {
  sessionId: string | null;
  info?: ContainerInfo | null;
  profile: WireGuardProfile;
  value: DnsSettings;
  reset: ReactNode;
  save: (v: DnsSettings) => Promise<void>;
}) {
  const initial = sanitizeDns(value);
  const [draft, setDraft] = useState(initial);
  const [testing, setTesting] = useState(false);
  const [report, setReport] = useState<ConnectionReport>();
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(initial) !== JSON.stringify(draft);
  let error = "",
    primary: string[] = [];
  try {
    primary = dnsServers(draft.primary, profile);
    resolveDns(draft, profile);
  } catch (e) {
    error = (e as Error).message;
  }
  const running = info?.state === "running" && info.appliedNetwork === "wireguard" && !info.pending;
  const test = async () => {
    if (!sessionId) return;
    setTesting(true);
    setReport(undefined);
    try {
      setReport(await call("container:testWireGuard", { sessionId }, "Could not test this connection"));
    } finally {
      setTesting(false);
    }
  };
  return (
    <section className={`field vpn-dns${reset ? " over" : ""}`} aria-label="WireGuard DNS">
      <div className="row wrap">
        <strong className="grow">DNS settings {reset}</strong>
        {sessionId && (
          <button className="btn sm" disabled={testing || !running || dirty || saving} onClick={test}>
            {testing ? <Spinner /> : <Activity size={14} />} {testing ? "Testing…" : "Test connection"}
          </button>
        )}
      </div>
      <div className="dns-settings">
        <Resolver title="Primary DNS" choice={draft.primary} profile={profile} change={(primary) => setDraft({ ...draft, primary })} />
        <div className="field">
          <div className="row">
            <Toggle
              label="Automatic fallback"
              on={!!draft.fallback}
              onChange={(on) => setDraft({ ...draft, fallback: on ? { provider: primary.includes("1.1.1.1") ? "google" : "cloudflare" } : null })}
            />
            <span>Automatic fallback</span>
          </div>
          {draft.fallback ? (
            <Resolver title="Backup DNS" choice={draft.fallback} profile={profile} change={(fallback) => setDraft({ ...draft, fallback })} />
          ) : (
            <span className="hint">Only use the primary servers. DNS stays inside the VPN.</span>
          )}
        </div>
      </div>
      {draft.fallback && (
        <span className="hint">
          Pico checks example.com every 30 seconds. If primary servers stop responding, your lookups go to the backup through the VPN until recovery.
        </span>
      )}
      {primary.length > 3 && (
        <span className="hint">{draft.fallback ? "Pico uses up to three responding servers." : "Most Linux tools use only the first three addresses."}</span>
      )}
      {error && (
        <div role="alert" className="banner warn">
          {error}
        </div>
      )}
      {dirty && (
        <div className="row wrap">
          <span className="hint grow">
            Applying DNS can replace {sessionId ? "this container" : "containers using these defaults"}. Finish active work first.
          </span>
          <button
            className="btn sm primary"
            disabled={!!error || saving || testing}
            onClick={async () => {
              setSaving(true);
              try {
                await save(draft);
              } finally {
                setSaving(false);
              }
            }}
          >
            Apply DNS
          </button>
        </div>
      )}
      {!dirty && sessionId && (
        <>
          {info?.dnsStatus && (
            <span className="hint">
              <b>{info.dnsStatus.source === "fallback" ? "Backup active" : "Primary active"}</b> · {info.dnsStatus.active.join(" · ")}
            </span>
          )}
          {info?.dnsStatus?.warning && <div className="banner warn">{info.dnsStatus.warning}</div>}
          <span className="hint">
            {running ? "Tests connect to 1.1.1.1 over TLS and ask each listed server for example.com." : "Start a WireGuard session to test its connection."}
          </span>
          {running && report && <Results report={report} />}
        </>
      )}
      {!sessionId && !dirty && <span className="hint">Test the connection in a running session’s Container tab.</span>}
    </section>
  );
}

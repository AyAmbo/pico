import { useState } from "react";
import { deferredTerminal } from "../terminal/deferredTerminal";
import { Copy, KeyRound, LogIn, Radio, Trash2 } from "lucide-react";
import { fields, stringValue, type ProbeResult, type ProviderConfig } from "@shared/model-config";
import type { ProviderInfo } from "@shared/ipc";
import { confirmDialog } from "../../components/dialogs";
import { Spinner } from "../../components/primitives";
import { call, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { apiNames } from "./editor";
import { Compatibility, Field, Flag, MapFields, group } from "./Fields";

const LoginTerminal = deferredTerminal(async () => (await import("./LoginTerminal")).LoginTerminal);

type Props = {
  profileId: string;
  provider: string;
  value: ProviderConfig;
  info?: ProviderInfo;
  inheritedApi?: string;
  canRename: boolean;
  set: (p: ProviderConfig) => void;
  rename: (id: string) => void;
  duplicate: () => void;
  remove: () => void;
  refresh: () => void;
  imported: (ids: string[]) => void;
};

function Credentials({ profileId, provider, info, refresh, value }: Props) {
  const [key, setKey] = useState<string | null>(null);
  const [login, setLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const stored = info?.hasStoredKey;
  const source = stored
    ? info.authKind === "oauth"
      ? "Profile sign-in"
      : "Stored profile key"
    : value.apiKey
      ? "Inline key or reference in models.json"
      : info?.envVar || "No saved key";
  async function signIn() {
    // pi's login command can launch the browser itself before it returns control to pico.
    const allowed = await confirmDialog({
      title: "Allow browser sign-in?",
      message: `pi may open your default browser to sign in to ${provider}. This permission applies only to this sign-in attempt.`,
      confirmLabel: "Allow sign-in",
    });
    if (allowed) setLogin(true);
  }
  async function save(next: string | null) {
    if (
      !(await confirmDialog({
        title: next ? "Save profile key now?" : "Remove profile credential?",
        message:
          "This applies immediately and restarts active pi sessions after their turns. Network restrictions apply immediately. Unsaved model edits remain in the editor.",
        confirmLabel: next ? "Save key" : "Remove",
        danger: !next,
      }))
    )
      return;
    setBusy(true);
    const result = await call("providers:setApiKey", { profileId, provider, apiKey: next });
    setBusy(false);
    if (result) {
      setKey(null);
      refresh();
    }
  }
  return (
    <div className="model-credentials">
      <strong>Authentication</strong>
      <div className="model-hint">
        {source}
        {!!stored && !!value.apiKey && " takes priority over the key in models.json."}
      </div>
      {key !== null ? (
        <div className="model-inline">
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            placeholder="Profile API key"
            aria-label="Profile API key"
            value={key}
            onChange={(ev) => setKey(ev.target.value)}
          />
          <button className="btn sm" onClick={() => setKey(null)}>
            Cancel
          </button>
          <button className="btn primary sm" disabled={busy || !key.trim()} onClick={() => void save(key.trim())}>
            Save key
          </button>
        </div>
      ) : (
        <div className="model-actions">
          <button className="btn sm" onClick={() => setKey("")}>
            <KeyRound size={14} />
            {stored ? "Replace key" : "API key"}
          </button>
          <button className="btn sm" onClick={signIn}>
            <LogIn size={14} />
            Sign in
          </button>
          {stored && (
            <button className="btn sm ghost danger" disabled={busy} onClick={() => void save(null)}>
              Remove credential
            </button>
          )}
        </div>
      )}
      {login && (
        <LoginTerminal
          profileId={profileId}
          provider={provider}
          onClose={() => {
            setLogin(false);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function Discovery({ profileId, provider, value, info, imported }: Props) {
  const sessions = useApp((s) => s.sessions).filter(
    (s) => s.runtime === "container" && s.driver !== "none" && s.status !== "paused" && s.status !== "starting",
  );
  const [sessionId, choose] = useState("");
  const [send, setSend] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ response?: ProbeResult; error?: string; when: string; session: string; input: string }>();
  const [selected, select] = useState<string[]>([]);
  const [query, filter] = useState("");
  const session = sessions.find((s) => s.id === sessionId);
  const { baseUrl, apiKey, headers, api, authHeader } = value;
  const connection = { baseUrl, apiKey, headers, api, authHeader };
  const input = JSON.stringify([connection, provider, sessionId, send]);
  const current = result?.input === input ? result : undefined;
  const available = current?.response?.models.filter((id) => !value.models?.some((m) => m.id === id && (!m.type || m.type === "chat"))) ?? [];
  const matches = available.filter((id) => id.toLowerCase().includes(query.toLowerCase()));
  async function run() {
    if (!session) return;
    if (
      send &&
      !(await confirmDialog({
        title: "Send credentials for this check?",
        message:
          "Use the selected session to send the API key and custom headers to " +
          stringValue(baseUrl) +
          "/models. Only continue if you trust this server and session.",
        confirmLabel: "Send and check",
      }))
    )
      return;
    setTesting(true);
    setResult(undefined);
    select([]);
    filter("");
    const done = (r: { response?: ProbeResult; error?: string }) => setResult({ ...r, session: session.title, when: new Date().toLocaleTimeString(), input });
    try {
      done({ response: await invoke("providers:probe", { profileId, provider, sessionId, connection, useStoredKey: send }) });
    } catch (err) {
      done({ error: (err as Error).message });
    } finally {
      setTesting(false);
    }
  }
  return (
    <details className="model-discovery">
      <summary>Test connection &amp; find models</summary>
      <p className="model-hint">Check the models endpoint inside a running session. Its LAN and VPN rules apply. This check sends no prompt.</p>
      <label className="model-field">
        Session network
        <select className="select" value={sessionId} onChange={(ev) => choose(ev.target.value)}>
          <option value="">{sessions.length ? "Choose a container session" : "Start a container session first"}</option>
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </label>
      {(info?.hasStoredKey || !!apiKey || !!headers) && (
        <label className="model-check">
          <input type="checkbox" checked={send} onChange={(ev) => setSend(ev.target.checked)} />
          Include API key and headers
        </label>
      )}
      <button className="btn sm" disabled={testing || !session || !baseUrl} onClick={() => void run()}>
        {testing ? <Spinner /> : <Radio size={14} />}Test connection
      </button>
      {current && (
        <div role="status" className="model-hint">
          {current.session} · {current.when}
          <br />
          {current.error ??
            (current.response && (
              <>
                HTTP {current.response.status} ·{" "}
                {current.response.listed
                  ? current.response.models.length + " models returned, " + available.length + " new"
                  : current.response.status === 401 || current.response.status === 403
                    ? "Server reachable. Check credentials."
                    : "Server reachable. No compatible list returned. Add models manually."}
              </>
            ))}
        </div>
      )}
      {available.length > 0 && (
        <>
          <input type="search" className="input" placeholder="Filter discovered models" value={query} onChange={(ev) => filter(ev.target.value)} />
          <div className="model-options">
            {matches.map((id) => (
              <label key={id} className="model-check">
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={(ev) => select(ev.target.checked ? [...selected, id] : selected.filter((m) => m !== id))}
                />
                {id}
              </label>
            ))}
          </div>
          <button
            className="btn sm"
            disabled={!selected.length}
            onClick={() => {
              imported(selected.filter((id) => available.includes(id)));
              select([]);
            }}
          >
            Import selected ({selected.length})
          </button>
          <p className="model-hint">Review model limits, capabilities and pricing after import.</p>
        </>
      )}
    </details>
  );
}

export function Connection(props: Props) {
  const { provider, value, set, rename, canRename } = props;
  const [id, setId] = useState(provider);
  const e = { data: value, set };
  const api = stringValue(value.api) || props.inheritedApi || "";
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(stringValue(value.baseUrl));
  return (
    <div className="connection">
      <div className="model-grid">
        <div>
          <label className="model-field">
            Provider ID
            <input className="input" value={id} disabled={!canRename} onChange={(ev) => setId(ev.target.value)} spellCheck={false} />
          </label>
          {canRename && id !== provider && (
            <button className="btn sm" onClick={() => rename(id)}>
              Rename provider
            </button>
          )}
        </div>
        <Field e={e} k="name" title="Display name" hint={props.info?.name || provider} />
        <div className="full">
          <Field e={e} k="baseUrl" title="Endpoint URL" hint="Use provider default" />
          {local && <p className="model-hint warn-text">Localhost points inside the container. To reach this computer, use host.containers.internal.</p>}
        </div>
        <div className="full">
          <Field e={e} k="api" title="API format" options={apiNames} hint="Use provider or model setting" />
        </div>
      </div>
      <Credentials {...props} />
      <details>
        <summary>JSON key and request headers</summary>
        <Field e={e} k="apiKey" title="Inline key or environment reference" hint="Optional" secret />
        <p className="model-hint">
          Use a placeholder key for local servers that ignore authentication. Environment references must exist inside the session. Values starting with ! can
          execute commands in pi.
        </p>
        <Field e={e} k="oauth" title="OAuth flow" options={{ radius: "Radius" }} hint="Provider default" />
        <Flag e={e} k="authHeader" title="Send bearer authorization" />
        <MapFields e={group(e, "headers")} secret />
      </details>
      <details>
        <summary>Compatibility{fields(value.compat).sendSessionAffinityHeaders === true && <small>Affinity on</small>}</summary>
        <Compatibility e={group(e, "compat")} api={api} />
      </details>
      <Discovery {...props} />
      <div className="model-actions">
        <button className="btn sm ghost" onClick={props.duplicate}>
          <Copy size={14} />
          Duplicate provider
        </button>
        {Object.keys(value).length > 0 && (
          <button className="btn sm ghost danger" onClick={props.remove}>
            <Trash2 size={14} />
            Remove settings
          </button>
        )}
      </div>
    </div>
  );
}

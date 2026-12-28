import { useEffect, useMemo, useRef, useState } from "react";
import { Braces, Plus, RefreshCw, Search, Server, Star, Undo2, X } from "lucide-react";
import {
  formatted,
  parseModels,
  redacted,
  stringValue,
  withoutSecrets,
  type ModelConfig,
  type ModelDefault,
  type ModelKind,
  type ModelSnapshot,
  type ProviderConfig,
} from "@shared/model-config";
import { confirmDialog } from "../../components/dialogs";
import { Spinner } from "../../components/primitives";
import { invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { toast } from "../../stores/ui";
import { Connection } from "./Connection";
import { AddProvider, JsonEditor, Review } from "./EditorDialogs";
import { Models, NewModel } from "./Models";
import { endpointPort, matchesModel, modelRows, newModel, replaceProvider, uniqueId, type Inventory } from "./editor";
import "./providers.css";

type Dialog = "add" | "model" | "json" | "file" | "review";
type Draft = { reformat: boolean; profileId: string; original: ModelSnapshot; doc: ModelConfig; selection: ModelDefault };
// Stay in memory across navigation. Never persist credentials in browser storage.
let pending: Draft | undefined;
useApp.subscribe((state) => {
  if (pending?.profileId !== state.state?.activeProfile?.id) pending = undefined;
});

function safeUrl(value: unknown) {
  return stringValue((redacted({ baseUrl: value }) as ProviderConfig).baseUrl);
}
function stored(doc: ModelConfig, id: string): ProviderConfig {
  return Object.hasOwn(doc.providers, id) ? doc.providers[id]! : {};
}
function parsed(snapshot: ModelSnapshot) {
  try {
    return parseModels(snapshot.text);
  } catch {
    return undefined;
  }
}

export function Providers({ profileId }: { profileId: string }) {
  const [original, setOriginal] = useState<ModelSnapshot>();
  const [doc, edit] = useState<ModelConfig>();
  const [selection, select] = useState<ModelDefault>(null);
  const [inventory, setInventory] = useState<Inventory>();
  const [query, filter] = useState("");
  const [chosen, choose] = useState("");
  const [connection, showConnection] = useState(false);
  const [expanded, expand] = useState("");
  const [dialog, open] = useState<Dialog>();
  const [conflict, setConflict] = useState<ModelSnapshot>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [reformat, setReformat] = useState(false);
  const serial = useRef(0);

  function activate(id: string, settings = false) {
    choose(id);
    showConnection(settings);
    expand("");
    open(undefined);
  }
  function load(snapshot: ModelSnapshot) {
    setOriginal(snapshot);
    select(snapshot.defaultModel);
    filter("");
    activate("");
    setError("");
    setReformat(false);
    try {
      edit(parseModels(snapshot.text));
    } catch (err) {
      edit(undefined);
      setError((err as Error).message);
    }
  }
  async function refresh() {
    const request = ++serial.current;
    setLoading(true);
    try {
      const data = await invoke("providers:inventory", { profileId });
      if (serial.current === request) {
        setInventory(data);
        if (useApp.getState().state?.activeProfile?.id === profileId)
          useApp.setState({ models: data.available == null ? "unknown" : data.available.length ? "ready" : "missing" });
      }
    } catch (err) {
      if (serial.current === request) setError((err as Error).message);
    } finally {
      if (serial.current === request) setLoading(false);
    }
  }
  async function reload() {
    setBusy(true);
    try {
      load(await invoke("providers:config", { profileId }));
      void refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (!profileId) return;
    if (pending?.profileId === profileId) {
      setOriginal(pending.original);
      edit(pending.doc);
      select(pending.selection);
      setReformat(pending.reformat);
      void refresh();
    } else void reload();
  }, [profileId]);
  const baseline = useMemo(() => original && parsed(original), [original]);
  const draftText = useMemo(() => formatted(doc), [doc]);
  const baselineText = useMemo(() => formatted(baseline), [baseline]);
  const dirty = !!(original && doc && (reformat || baselineText !== draftText || JSON.stringify(selection) !== JSON.stringify(original.defaultModel)));
  useEffect(() => {
    if (!original || profileId !== useApp.getState().state?.activeProfile?.id) return;
    pending = dirty && doc ? { profileId, original, selection, doc, reformat } : undefined;
  }, [doc, original, selection, dirty, profileId, reformat]);

  if (!original)
    return error ? (
      <div role="alert">
        {error}{" "}
        <button className="btn sm" onClick={() => void reload()}>
          Retry
        </button>
      </div>
    ) : (
      <Spinner />
    );
  const config = doc ?? { providers: {} };
  const ids = new Set(Object.keys(config.providers));
  for (const item of inventory?.providers ?? [])
    if (
      item.hasStoredKey ||
      (item.modelCount &&
        (!baseline ||
          !Object.hasOwn(baseline.providers, item.id) ||
          Object.hasOwn(config.providers, item.id) ||
          inventory?.catalog.some((m) => m.provider === item.id)))
    )
      ids.add(item.id);
  if (selection) ids.add(selection.provider);
  if (chosen) ids.add(chosen);
  const q = query.trim().toLowerCase();
  const options = [...ids]
    .map((id) => {
      const value = stored(config, id);
      const info = inventory?.providers.find((p) => p.id === id);
      const name = stringValue(value.name) || info?.name || id;
      const rows = modelRows(id, value, inventory, baseline && stored(baseline, id));
      const url = safeUrl(value.baseUrl) || safeUrl(rows[0]?.base.baseUrl);
      const match = [id, name, url].some((s) => s.toLowerCase().includes(q));
      const port = endpointPort(url);
      const detail = [port && "Port " + port, rows.length + " model" + (rows.length === 1 ? "" : "s")].filter(Boolean).join(" · ");
      return { id, name, detail, match, url, rows, value, info };
    })
    .filter((o) => o.match || o.rows.some((r) => matchesModel(r, q)));
  const active = options.find((o) => o.id === chosen) ?? options[0];
  const provider = active?.id ?? "";
  const value = active?.value ?? {};
  const builtin = inventory?.catalog.some((m) => m.provider === provider);
  const close = () => open(undefined);
  function update(p: ProviderConfig) {
    edit(replaceProvider(config, provider, p));
    setError("");
  }
  function add(id: string, p?: ProviderConfig) {
    if (p) edit(replaceProvider(config, id, p));
    filter("");
    activate(id, true);
  }
  function rename(raw: string) {
    const id = raw.trim();
    if (id.length > 128 || id.includes("..") || !/^[a-z0-9][a-z0-9._-]*$/i.test(id) || ids.has(id) || inventory?.providers.some((p) => p.id === id)) {
      setError("Choose an unused provider ID with letters, digits, dots, underscores or dashes.");
      return;
    }
    edit(replaceProvider(replaceProvider(config, provider, undefined), id, value));
    if (selection?.provider === provider) select({ ...selection, provider: id });
    filter("");
    activate(id, true);
    setError("");
  }
  async function remove() {
    if (
      !(await confirmDialog({
        title: "Remove provider settings?",
        message: "Remove " + provider + " from models.json. Pi’s catalog and separately stored credentials are kept.",
        danger: true,
        confirmLabel: "Remove",
      }))
    )
      return;
    edit(replaceProvider(config, provider, undefined));
    if (selection?.provider === provider) select(null);
    filter("");
    activate("");
  }
  function append(names: string[], type: ModelKind = "chat") {
    const index = value.models?.length ?? 0;
    update({ ...value, models: [...(value.models ?? []), ...names.map((id) => newModel(type, id))] });
    filter("");
    activate(provider);
    expand("model-" + index);
  }
  async function restore() {
    if (
      dirty &&
      !(await confirmDialog({
        title: "Replace current draft?",
        message: "Load the last backup for review. Your unsaved edits will be discarded.",
        confirmLabel: "Load backup",
      }))
    )
      return;
    try {
      const backup = await invoke("providers:backup", { profileId });
      edit(parseModels(backup.text));
      setReformat(false);
      select(backup.defaultModel);
      setError("");
      filter("");
      activate("");
    } catch (err) {
      setError((err as Error).message);
    }
  }
  async function review() {
    setBusy(true);
    setError("");
    try {
      const fresh = await invoke("providers:config", { profileId });
      const changed = fresh.revision !== original!.revision;
      setConflict(changed ? fresh : undefined);
      if (!changed) await invoke("providers:validate", { profileId, text: draftText });
      open("review");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(restart: boolean) {
    setBusy(true);
    try {
      const snapshot = await invoke("providers:save", { profileId, text: draftText, reformat, revision: original!.revision, defaultModel: selection, restart });
      load(snapshot);
      choose(provider);
      showConnection(connection);
      void refresh();
      toast("success", "Provider settings saved");
    } catch (err) {
      close();
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="providers">
      {doc && (
        <>
          <div className="provider-tools">
            <label className="provider-search">
              <Search size={16} />
              <input
                aria-label="Search providers and models"
                placeholder="Search providers, models or ports"
                type="search"
                value={query}
                onChange={(ev) => {
                  filter(ev.target.value);
                  expand("");
                }}
              />
            </label>
            <button className="btn primary" onClick={() => open("add")}>
              <Plus size={16} />
              Add provider
            </button>
          </div>
          <div className="provider-layout">
            <aside className="provider-rail">
              <div className="provider-list">
                {options.map((o) => (
                  <button key={o.id} className="provider-option" aria-current={provider === o.id} onClick={() => activate(o.id)}>
                    <Server size={16} />
                    <span>
                      <b>{o.name}</b>
                      <small>{o.detail}</small>
                    </span>
                  </button>
                ))}
              </div>
              {!!active && (
                <select className="select provider-picker" aria-label="Provider" value={provider} onChange={(ev) => activate(ev.target.value)}>
                  {options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} · {o.detail}
                    </option>
                  ))}
                </select>
              )}
              <div className="provider-default">
                <Star size={15} />
                <span>
                  New sessions<small>{selection ? selection.provider + "/" + selection.model : "Pi default"}</small>
                </span>
                {selection && (
                  <button className="icon-btn sm" title="Clear default" aria-label="Clear profile default" onClick={() => select(null)}>
                    <X size={14} />
                  </button>
                )}
              </div>
            </aside>
            <section className="provider-panel">
              {!active ? (
                <div className="provider-empty">
                  {q ? (
                    "No matches. Try a provider name, model ID or port."
                  ) : loading ? (
                    <Spinner />
                  ) : (
                    <>
                      <Server />
                      <h3>Connect a model provider</h3>
                      <p>Choose Add provider for a pi sign-in, a local server or a custom endpoint.</p>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <header className="provider-head">
                    <div className="model-actions">
                      <h3 className="grow">{active.name}</h3>
                      <button className="btn sm" onClick={() => open("model")}>
                        <Plus size={14} />
                        Add model
                      </button>
                    </div>
                    <code>{active.url || provider}</code>
                  </header>
                  <div className="provider-tabs">
                    <button aria-pressed={!connection} onClick={() => showConnection(false)}>
                      Models <small>{active.rows.length}</small>
                    </button>
                    <button aria-pressed={connection} onClick={() => showConnection(true)}>
                      Connection
                    </button>
                    <button onClick={() => open("json")}>
                      <Braces size={14} />
                      JSON
                    </button>
                  </div>
                  {connection ? (
                    <Connection
                      key={provider}
                      profileId={profileId}
                      provider={provider}
                      value={value}
                      info={active.info}
                      inheritedApi={inventory?.catalog.find((m) => m.provider === provider && m.type === "chat")?.api}
                      canRename={!!inventory && !builtin && !active.info?.hasStoredKey && Object.hasOwn(config.providers, provider)}
                      rename={rename}
                      set={update}
                      refresh={() => void refresh()}
                      imported={append}
                      remove={() => void remove()}
                      duplicate={() => add(uniqueId(provider + "-copy", [...ids]), { ...withoutSecrets(value), name: active.name + " copy" })}
                    />
                  ) : (
                    <Models
                      key={provider}
                      p={value}
                      provider={provider}
                      rows={active.rows}
                      query={active.match ? "" : q}
                      known={!!inventory?.available}
                      loading={loading}
                      selection={selection}
                      select={select}
                      update={update}
                      add={() => open("model")}
                      expanded={expanded}
                      expand={(k) => {
                        choose(provider);
                        expand(k);
                        if (k) filter("");
                      }}
                    />
                  )}
                </>
              )}
            </section>
          </div>
        </>
      )}
      <footer className="provider-save">
        {error && (
          <div role="alert" className="banner warn">
            {error}
          </div>
        )}
        {!original.schema && <div className="model-hint">Pi’s schema is unavailable. Only structural checks and numeric limits apply.</div>}
        {inventory && (!inventory.available || !inventory.catalog.length) && (
          <div className="model-hint">Pi’s catalog or availability could not be loaded. Check your runtime and Podman.</div>
        )}
        <div className="model-actions">
          <button className="btn sm ghost" onClick={() => open("file")}>
            <Braces size={14} />
            models.json
          </button>
          {original.backup && (
            <button className="btn sm ghost" disabled={busy} onClick={() => void restore()}>
              <Undo2 size={14} />
              Restore previous
            </button>
          )}
          <span className="grow" />
          {dirty ? (
            <>
              <button
                className="btn sm ghost"
                disabled={busy}
                onClick={async () => {
                  if (await confirmDialog({ title: "Discard unsaved changes?", message: "Reload settings from disk.", confirmLabel: "Discard", danger: true }))
                    void reload();
                }}
              >
                Discard
              </button>
              <button className="btn sm primary" disabled={busy} onClick={() => void review()}>
                Review changes
              </button>
            </>
          ) : (
            <>
              {inventory?.available && (
                <small className="model-hint">
                  <span className="availability yes" /> Available in pi
                </small>
              )}
              <button className="icon-btn" disabled={busy || loading} onClick={() => void reload()} title="Reload from disk" aria-label="Reload from disk">
                {loading ? <Spinner /> : <RefreshCw size={15} />}
              </button>
            </>
          )}
        </div>
      </footer>
      {dialog === "add" && <AddProvider inventory={inventory} ids={[...ids]} select={add} onClose={close} />}
      {dialog === "model" && active && <NewModel existing={active.rows} onClose={close} done={(id, type) => append([id], type)} />}
      {(dialog === "json" || dialog === "file") && (
        <JsonEditor
          text={dialog === "json" ? formatted(value) : doc ? draftText : original.text}
          provider={dialog === "json" ? provider : undefined}
          onClose={close}
          onApply={(data) => {
            if (dialog === "json") update(stored(data, provider));
            else {
              edit(data);
              activate("");
              filter("");
              setReformat(original.text !== formatted(data));
            }
            expand("");
            setError("");
            close();
          }}
        />
      )}
      {dialog === "review" && (
        <Review
          original={original}
          doc={config}
          selection={selection}
          conflict={conflict}
          inventory={inventory}
          busy={busy}
          save={(restart) => void save(restart)}
          reload={() => void reload()}
          onClose={close}
        />
      )}
    </div>
  );
}

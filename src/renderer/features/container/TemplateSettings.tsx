import { useEffect, useState } from "react";
import { Box, Check, Copy, Download, Layers3, Pencil, Plus, Trash2, Upload } from "lucide-react";
import {
  BASES,
  BUILTINS,
  FAMILIES,
  parseDraft,
  templatePackages,
  type TemplateCatalog,
  type ContainerTemplate,
  type TemplateDraft,
  type TemplateBase,
} from "@shared/templates";
import { Modal, Spinner } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { call, invoke } from "../../lib/api";
import { toast, useUi } from "../../stores/ui";
import "./templates.css";

const empty: TemplateDraft = { name: "", base: "standard", apt: [], pip: [], npm: [] };
export const labels = { apt: "APT packages", pip: "Python packages", npm: "npm packages" };
const examples = { apt: "tree  sqlite3", pip: "requests  Pillow==11.3.0", npm: "typescript  prettier" };
export const manageTemplates = () => useUi.getState().navigate({ kind: "page", page: "settings", section: "templates" });

export function useTemplates() {
  const [catalog, set] = useState<TemplateCatalog>();
  const [error, setError] = useState("");
  const refresh = async () => {
    try {
      set(await invoke("templates:list", undefined));
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
  }, []);
  return { catalog, refresh, error };
}

type Edit = { initial: TemplateDraft; change?: ContainerTemplate };
export function RecipeEditor({ initial, change, close, saved }: { close: () => void; saved: (t: ContainerTemplate) => void } & Edit) {
  const [name, setName] = useState(initial.name);
  const [base, setBase] = useState(initial.base);
  const [lists, setLists] = useState({ apt: initial.apt.join(" "), pip: initial.pip.join(" "), npm: initial.npm.join(" ") });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setSaving(true);
    try {
      const names = (s: string) => s.split(/[\s,]+/).filter(Boolean);
      const draft = parseDraft({ name, base, apt: names(lists.apt), pip: names(lists.pip), npm: names(lists.npm) });
      const result = await invoke("templates:save", { draft, change: change && { id: change.id, version: change.version } });
      saved(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={change ? "Edit template" : "New container template"}
      onClose={close}
      icon={<Layers3 size={18} />}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={!name.trim() || saving} onClick={() => void save()}>
            {change ? "Save version " + (change.version + 1) : "Save template"}
          </button>
        </>
      }
    >
      <div className="template-editor">
        <label className="field">
          Template name
          <input
            data-initial-focus
            className="input"
            value={name}
            maxLength={64}
            placeholder="My development environment"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          Base template
          <select className="select" value={base} onChange={(e) => setBase(e.target.value as TemplateBase)}>
            {BUILTINS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <span className="hint">{BASES[base].description}</span>
        {FAMILIES.map((k) => (
          <label key={k} className="field">
            {labels[k]}
            <textarea
              className="textarea mono"
              rows={2}
              placeholder={examples[k]}
              spellCheck={false}
              value={lists[k]}
              onChange={(e) => setLists({ ...lists, [k]: e.target.value })}
            />
          </label>
        ))}
        <span className="hint">
          Separate names with spaces or commas. Use Debian names, Python wheels or npm registry packages. pnpm skips install scripts. Add npm here if your
          project needs the npm CLI. Saving doesn’t download software or change existing sessions.
        </span>
        {error && (
          <div role="alert" className="banner danger">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

function TemplateCard({ t, refresh, edit }: { t: TemplateCatalog["templates"][number]; refresh: () => Promise<void>; edit: (e: Edit) => void }) {
  const [busy, setBusy] = useState(false);
  const builtin = Object.hasOwn(BASES, t.id);
  const build = async () => {
    setBusy(true);
    const r = await call("templates:build", { id: t.id, version: t.version }, "Build failed");
    if (r?.ok) {
      toast("success", t.name + " is ready");
      await refresh();
    }
    setBusy(false);
  };
  const remove = async () => {
    if (
      !(await confirmDialog({
        title: "Delete " + t.name + "?",
        message: "Existing sessions keep this version. If this is the default, new sessions will use Standard. Cached Podman images are kept.",
        danger: true,
        confirmLabel: "Delete template",
      }))
    )
      return;
    await call("templates:delete", { id: t.id }, "Could not delete the template");
    await refresh();
  };
  const packages = templatePackages(t);
  return (
    <article className="card template-card" aria-label={t.name}>
      <div className="row wrap">
        <Box size={17} className="accent-text" />
        <h3 className="grow">{t.name}</h3>
        <span className={"pill" + (t.ready ? " ok" : "")}>
          {t.ready ? (
            <>
              <Check size={12} /> Ready
            </>
          ) : (
            "Not built"
          )}
        </span>
      </div>
      <p className="sub">
        {builtin
          ? BASES[t.base].description
          : BASES[t.base].name + " · Version " + t.version + " · " + (t.apt.length + t.pip.length + t.npm.length) + " extra packages"}
      </p>
      {FAMILIES.some((k) => packages[k].length) && (
        <details className="template-package-list">
          <summary>Included packages</summary>
          {FAMILIES.map(
            (k) =>
              packages[k].length > 0 && (
                <p key={k}>
                  <b>{labels[k]}</b>
                  <br />
                  {packages[k].join(", ")}
                </p>
              ),
          )}
        </details>
      )}
      <div className="row wrap template-actions">
        {!t.ready && (
          <button className="btn sm primary" disabled={busy} onClick={() => void build()}>
            {busy ? (
              <>
                <Spinner />
                Building…
              </>
            ) : (
              "Build"
            )}
          </button>
        )}
        {!builtin && (
          <button className="btn sm" onClick={() => edit({ initial: t, change: t })}>
            <Pencil size={13} /> Edit
          </button>
        )}
        <button className="btn sm" onClick={() => edit({ initial: { ...t, name: t.name.slice(0, 57) + " copy" } })}>
          <Copy size={13} />
          Duplicate
        </button>
        <button
          className="icon-btn sm"
          title="Export template"
          aria-label={"Export " + t.name}
          onClick={() =>
            void call("templates:export", { id: t.id }).then((ok) => {
              if (ok) toast("success", "Template exported");
            })
          }
        >
          <Download size={15} />
        </button>
        {!builtin && (
          <button className="icon-btn sm danger" title="Delete template" aria-label={"Delete " + t.name} onClick={() => void remove()}>
            <Trash2 size={15} />
          </button>
        )}
      </div>
    </article>
  );
}

export function TemplateSettings() {
  const { catalog, refresh, error } = useTemplates();
  const [editor, setEditor] = useState<Edit>();
  const importFile = async () => {
    const [path] = await invoke("app:pickFiles", { title: "Import a container template (.json)" });
    if (!path) return;
    const t = await call("templates:import", { path }, "Cannot import template");
    if (t) setEditor({ initial: t });
  };
  if (error) return <div className="banner danger">{error}</div>;
  if (!catalog) return <Spinner />;
  const custom = catalog.templates.filter((t) => !Object.hasOwn(BASES, t.id));
  const pendingDefault = custom.find((t) => t.id === catalog.defaultId && !t.ready);
  const builtins = catalog.templates.filter((t) => Object.hasOwn(BASES, t.id));
  const cards = (entries: TemplateCatalog["templates"]) => (
    <div className="template-grid">
      {entries.map((t) => (
        <TemplateCard key={t.id} t={t} edit={setEditor} refresh={refresh} />
      ))}
    </div>
  );
  return (
    <>
      <div className="card template-default">
        <div className="row wrap">
          <label htmlFor="default-template" className="grow">
            <b>Default for new sessions</b>
          </label>
          <select
            id="default-template"
            className="select"
            value={catalog.defaultId}
            onChange={(e) => void call("templates:default", { id: e.target.value }).then(refresh)}
          >
            {catalog.templates.map((t) => (
              <option key={t.id} value={t.id} disabled={!t.ready && !Object.hasOwn(BASES, t.id)}>
                {t.name}
                {!t.ready && !Object.hasOwn(BASES, t.id) ? " (build first)" : ""}
              </option>
            ))}
          </select>
        </div>
        <p className="sub">Existing sessions keep their saved version. Built-in templates build on first use. Build custom templates here before using them.</p>
        {pendingDefault && (
          <div className="banner warn">
            Build {pendingDefault.name} v{pendingDefault.version} or change the default before starting a new session.
          </div>
        )}
      </div>
      <div className="row wrap">
        <b className="grow">My templates</b>
        <div className="row wrap">
          <button className="btn sm" onClick={() => void importFile()}>
            <Upload size={14} />
            Import
          </button>
          <button className="btn sm primary" onClick={() => setEditor({ initial: empty })}>
            <Plus size={14} />
            New template
          </button>
        </div>
      </div>
      {custom.length ? cards(custom) : <p className="muted view-desc">Create a template or duplicate a built-in one to add packages.</p>}
      <div className="banner neutral template-note">
        Builds use a separate internet connection outside session VPN and LAN rules. Only build packages you trust. No session files or credentials are mounted.
      </div>
      <b>Built-in templates</b>
      {cards(builtins)}
      {editor && (
        <RecipeEditor
          {...editor}
          close={() => setEditor(undefined)}
          saved={(t) => {
            setEditor(undefined);
            void refresh();
            toast("success", t.name + " saved", "Version " + t.version);
          }}
        />
      )}
    </>
  );
}

export function TemplatePicker({ close, create }: { close: () => void; create: (id: string) => void }) {
  const { catalog, error } = useTemplates();
  const [value, setValue] = useState("");
  const selected = catalog?.templates.find((t) => t.id === (value || catalog.defaultId));
  const canStart = selected && (selected.ready || Object.hasOwn(BASES, selected.id));
  return (
    <Modal
      title="New session from template"
      icon={<Layers3 size={18} />}
      onClose={close}
      footer={
        <>
          <button
            className="btn"
            onClick={() => {
              close();
              manageTemplates();
            }}
          >
            Manage templates
          </button>
          <span className="grow" />
          <button
            className="btn primary"
            disabled={!canStart}
            onClick={() => {
              if (selected) {
                close();
                create(selected.id);
              }
            }}
          >
            Create session
          </button>
        </>
      }
    >
      {error ? (
        <div className="banner danger">{error}</div>
      ) : !catalog ? (
        <Spinner />
      ) : (
        <div className="template-editor">
          <label className="field">
            Container template
            <select data-initial-focus className="select" value={value || catalog.defaultId} onChange={(e) => setValue(e.target.value)}>
              {catalog.templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.id === catalog.defaultId ? " (default)" : ""}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <>
              <span>{BASES[selected.base].description}</span>
              {FAMILIES.map(
                (k) =>
                  selected[k].length > 0 && (
                    <div key={k}>
                      <b>{labels[k]}</b>
                      <br />
                      {selected[k].join(", ")}
                    </div>
                  ),
              )}
              {!canStart ? (
                <div className="banner warn">Build this template in Settings first.</div>
              ) : (
                !selected.ready && <div className="banner neutral">First use downloads packages separately from the session network.</div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

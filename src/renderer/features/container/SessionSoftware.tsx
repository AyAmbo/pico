import { useEffect, useState } from "react";
import { Layers3, PackageCheck, RefreshCw, Trash2 } from "lucide-react";
import { formatBytes } from "@shared/format";
import type { SessionSummary } from "@shared/types";
import { BASES, FAMILIES, type SoftwareInfo, type TemplateDraft } from "@shared/templates";
import { confirmDialog } from "../../components/dialogs";
import { Spinner } from "../../components/primitives";
import { call, invoke } from "../../lib/api";
import { toast } from "../../stores/ui";
import { labels, manageTemplates, RecipeEditor, useTemplates } from "./TemplateSettings";

export function SessionSoftware({ session, refresh }: { session: SessionSummary; refresh: () => Promise<void> }) {
  const { catalog, refresh: refreshTemplates, error } = useTemplates();
  const sessionId = session.id;
  const [picked, pick] = useState("");
  const [applying, setApplying] = useState(false);
  const current = session.template;
  const selected = catalog?.templates.find((t) => t.id === (picked || current?.id || catalog.defaultId));
  const unchanged = current && selected?.id === current.id && selected.version === current.version;
  const busy = ["running", "paused", "waiting", "starting"].includes(session.status);
  const apply = async () => {
    if (!selected) return;
    const message = [
      session.idleHold ? "There is an active request to keep a background job running. Check it before switching." : "",
      "Switching can replace this container and stop its background jobs. The workspace, chat and persistent tools stay. You can lose system packages you haven’t marked for restore and other files inside the old container.",
      selected.ready ? "" : "The build will download packages separately from this session’s network rules.",
      "Remember any APT packages you need in Installed software first.",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!(await confirmDialog({ title: "Use " + selected.name + "?", message, danger: true, confirmLabel: "Apply template" }))) return;
    setApplying(true);
    const r = await call("session:template", { sessionId, id: selected.id, version: selected.version }, "Could not apply template");
    if (r?.ok) {
      toast("success", "Template saved", selected.name + " · v" + selected.version);
      pick("");
    }
    await Promise.all([refresh(), refreshTemplates()]);
    setApplying(false);
  };
  const rebuild = async () => {
    if (
      !(await confirmDialog({
        title: "Build the saved version?",
        message: "A separate Podman build downloads the packages listed here outside this session’s VPN and LAN settings. Only build packages you trust.",
        confirmLabel: "Build",
      }))
    )
      return;
    setApplying(true);
    if ((await call("templates:build", { sessionId }, "Build failed"))?.ok) toast("success", "Template ready", "Start the session to use it.");
    await refreshTemplates();
    setApplying(false);
  };
  return (
    <section className="card session-software">
      <div className="row wrap">
        <Layers3 size={17} className="accent-text" />
        <h3 className="grow">Container template</h3>
        <button className="btn sm" onClick={manageTemplates}>
          Manage templates
        </button>
      </div>
      <p className="sub">
        {current ? (
          <>
            <b>
              {current.name} · v{current.version}
            </b>{" "}
            · User tools live in <code>/pico/tools</code> and survive container replacement.
          </>
        ) : session.templateInvalid ? (
          "The saved recipe is invalid. Choose another template."
        ) : (
          "Legacy container · Choose a template to enable persistent user tools. Existing software stays until you switch or change the container configuration."
        )}
      </p>
      {error && <div className="banner danger">{error}</div>}
      {catalog && (
        <div className="row wrap">
          <select className="select grow" aria-label="Session template" value={selected?.id ?? ""} onChange={(e) => pick(e.target.value)}>
            {!selected && <option value="">Select a template…</option>}
            {catalog.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} · v{t.version}
                {t.id === current?.id && t.version > current.version ? " (update available)" : ""}
              </option>
            ))}
          </select>
          <button
            className="btn sm primary"
            disabled={!selected || !!unchanged || applying || busy}
            title={busy ? "Stop or wait for the agent to finish" : undefined}
            onClick={() => void apply()}
          >
            {applying ? <Spinner /> : selected && !selected.ready && !unchanged ? "Build and apply" : "Apply template"}
          </button>
        </div>
      )}
      {selected && (
        <p className="hint">
          {BASES[selected.base].description} {FAMILIES.flatMap((k) => selected[k]).join(", ")}
        </p>
      )}
      {current && !Object.hasOwn(BASES, current.id) && (
        <details className="template-package-list">
          <summary>Saved recipe · v{current.version}</summary>
          <p>
            {BASES[current.base].name} · {FAMILIES.flatMap((k) => current[k]).join(", ") || "No extra packages"}
          </p>
          <button className="btn sm" disabled={applying} onClick={() => void rebuild()}>
            Build saved version
          </button>
        </details>
      )}
      <Installed key={sessionId} session={session} update={refreshTemplates} busy={busy || applying} />
    </section>
  );
}

function Installed({ session, update, busy }: { session: SessionSummary; update: () => Promise<void>; busy: boolean }) {
  const sessionId = session.id;
  const [info, setInfo] = useState<SoftwareInfo>();
  const [working, setWorking] = useState(false);
  const [open, setOpen] = useState(false);
  const [editor, setEditor] = useState<TemplateDraft>();
  const [error, setError] = useState("");
  const remember = session.rememberedApt ?? [];
  const reload = async () => {
    setError("");
    try {
      setInfo(await invoke("session:software", { sessionId }));
    } catch (e) {
      setError((e as Error).message);
      setInfo(undefined);
    }
  };
  useEffect(() => {
    if (open) void reload();
  }, [open, session.status, session.template?.id, session.template?.version]);
  async function toggle(name: string) {
    const adding = !remember.includes(name);
    setWorking(true);
    const packages = adding ? [...remember, name] : remember.filter((n) => n !== name);
    const result = await call("session:rememberApt", { sessionId, packages }, "Cannot update remembered packages");
    if (result?.ok) toast("success", adding ? "Package remembered" : "Removed from restore list", name);
    setWorking(false);
  }
  async function action(retry: boolean) {
    if (
      !retry &&
      !(await confirmDialog({
        title: "Clear this session’s cache?",
        message: "Deletes the contents of /pico/tools/.cache, including npm and pip download caches. Installed packages stay.",
        danger: true,
        confirmLabel: "Clear cache",
      }))
    )
      return;
    setWorking(true);
    const result = await call(retry ? "session:restoreApt" : "session:clearToolCache", { sessionId });
    if (result)
      toast(result.ok ? "success" : "error", result.ok ? (retry ? "Packages restored" : "Cache cleared") : "Could not restore packages", result.message);
    await reload();
    setWorking(false);
  }
  function save() {
    const t = session.template;
    const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])];
    setEditor({
      name: "",
      base: t?.base ?? "minimal",
      apt: merge(t?.apt ?? [], [...(info?.apt ?? []), ...remember]),
      pip: merge(t?.pip ?? [], info?.pip ?? []),
      npm: merge(t?.npm ?? [], info?.npm ?? []),
    });
  }
  const packages = [...new Set([...remember, ...(info?.apt ?? [])])];
  return (
    <div className="installed-software">
      <div className="row wrap">
        <button className="installed-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <PackageCheck size={16} />
          Installed software <span className="muted">{open ? "−" : "+"}</span>
        </button>
        {remember.length > 0 && <span className="pill">{remember.length} remembered</span>}
        <span className="grow" />
        {open && (
          <button className="icon-btn sm" onClick={() => void reload()} aria-label="Refresh software">
            <RefreshCw size={14} />
          </button>
        )}
      </div>
      {open && (
        <div className="installed-body">
          {error ? (
            <div className="banner danger">{error}</div>
          ) : !info ? (
            <Spinner />
          ) : !info.running ? (
            <p className="muted">Start this session to scan installed packages and tool storage.</p>
          ) : (
            <>
              <div className="row wrap">
                {info.toolsBytes !== undefined && (
                  <span className="grow">
                    <b>{formatBytes(info.toolsBytes)}</b> in tools · {formatBytes(info.cacheBytes ?? 0)} cache
                  </span>
                )}
                <div className="row wrap">
                  {info.cacheBytes !== undefined && (
                    <button className="btn sm" disabled={working || busy || !info.cacheBytes} onClick={() => void action(false)}>
                      <Trash2 size={13} />
                      Clear cache
                    </button>
                  )}
                  <button className="btn sm" disabled={working} onClick={save}>
                    Save to template
                  </button>
                </div>
              </div>
              {(["pip", "npm"] as const).map((k) => (
                <div key={k}>
                  <b>{labels[k]}</b>
                  <span className="muted"> · {info[k].join(", ") || "No extras detected"}</span>
                </div>
              ))}
            </>
          )}
          <div>
            <b>Additional APT packages</b>
            <p className="hint">
              Check packages to reinstall after replacement. Downloads use this session’s network rules. Unchecking leaves the installed package in place.
            </p>
          </div>
          {packages.length ? (
            <div className="package-checks">
              {packages.map((name) => (
                <label key={name}>
                  <input type="checkbox" checked={remember.includes(name)} disabled={working || busy} onChange={() => void toggle(name)} />
                  {name}
                  {info?.missing.includes(name) && <span className="pill warn">Missing</span>}
                </label>
              ))}
            </div>
          ) : (
            <span className="muted">No extra packages detected.</span>
          )}
          {!!info?.missing.length && (
            <div className="banner warn wrap">
              <span className="grow">{info.error ?? "Some remembered packages are missing."}</span>
              <button className="btn sm" disabled={working || busy} onClick={() => void action(true)}>
                Retry restore
              </button>
            </div>
          )}
          <span className="hint">
            Save to template copies package names for review. Files, credentials, project dependencies and private package sources stay out of the recipe.
          </span>
        </div>
      )}
      {editor && (
        <RecipeEditor
          initial={editor}
          close={() => setEditor(undefined)}
          saved={(t) => {
            toast("success", "Template saved", t.name);
            setEditor(undefined);
            void update();
          }}
        />
      )}
    </div>
  );
}

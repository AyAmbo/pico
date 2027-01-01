import { useEffect, useRef, useState } from "react";
import { Plus, Trash2, Plug } from "lucide-react";
import { defaultServer, mcpDestination, type McpChange, type McpDraft, type McpServer } from "@shared/mcp";
import type { TemplateCatalog } from "@shared/templates";
import { Modal, Toggle } from "../../components/primitives";

export type Editor = { server?: McpServer; duplicate?: boolean };
type Credential = { key: string; value: string; saved: boolean; destination?: string };
export const connections = { session: "Session container", managed: "Separate container", http: "Remote HTTP" };
export const modes = { direct: "Direct", deferred: "On demand", codemode: "Code mode", hidden: "Hidden" };
const descriptions = {
  direct: "Include tools with each request. Works with most models.",
  deferred: "Find tools with tool_search. Enable it in Permissions → Extensions.",
  codemode: "Call tools from scripts. Enable codemode in Permissions → Extensions.",
  hidden: "Keep the connection open without offering its tools to the model.",
};

export function ServerEditor({
  editor: { server, duplicate },
  catalog,
  save,
  close,
}: {
  editor: Editor;
  catalog?: TemplateCatalog;
  save: (action: McpChange) => Promise<void>;
  close: () => void;
}) {
  const [form, setForm] = useState<McpDraft>(() =>
    server ? { ...server, ...(duplicate ? { name: server.name + "-copy", enabled: false } : {}) } : defaultServer(),
  );
  const jsonArgs = form.args.some((arg) => !arg || /[\r\n]/.test(arg));
  const [args, setArgs] = useState(jsonArgs ? JSON.stringify(form.args, null, 2) : form.args.join("\n"));
  const [rows, credentials] = useState<Credential[]>(() => (duplicate ? [] : (server?.keys ?? []).map((key) => ({ key, value: "", saved: true }))));
  const [removeKeys, setRemoveKeys] = useState<string[]>([]);
  // Keep the references while switching connection types. A replacement
  // typed for one destination must never be submitted to a different one.
  const destination = mcpDestination(form, args);
  const initialDestination = useRef(destination);
  const changed = destination !== initialDestination.current;
  const valueFor = (row: Credential) => (row.destination === destination ? row.value : "");
  const remove = (row: Credential) => {
    if (row.saved) setRemoveKeys([...removeKeys, row.key]);
    credentials(rows.filter((item) => item !== row));
  };
  const [error, setError] = useState("");
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) alert.current?.focus();
  }, [error]);
  const [busy, working] = useState(false);
  const patch = (changes: Partial<McpDraft>) => setForm({ ...form, ...changes });
  const http = form.kind === "http";
  const editing = server && !duplicate;
  const submit = async () => {
    setError("");
    working(true);
    try {
      const values = Object.fromEntries(rows.map((r) => [r.key.trim(), valueFor(r) || (r.saved ? null : "")]));
      if (rows.length !== Object.keys(values).length) throw Error("Give each credential a unique name.");
      let parsed = args ? args.split("\n") : [];
      if (jsonArgs && !http) {
        try {
          parsed = JSON.parse(args);
        } catch {
          throw Error("Enter a JSON array of strings for the arguments.");
        }
      }
      const draft = { ...form, args: parsed };
      await save({ type: "save", draft, values, edit: editing ? { id: server.id, revision: server.revision, removeKeys } : undefined });
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      working(false);
    }
  };
  return (
    <Modal
      title={duplicate ? "Duplicate MCP server" : editing ? "Edit MCP server" : "Add MCP server"}
      icon={<Plug size={18} />}
      onClose={() => !busy && close()}
      footer={
        <>
          <button className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "Saving…" : "Save server"}
          </button>
        </>
      }
    >
      <div className="mcp-form">
        <div className="mcp-grid">
          <label>
            Server name
            <input
              data-initial-focus
              className="input"
              placeholder="project-docs"
              maxLength={40}
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>
          <label>
            Connection
            <select aria-label="Connection" className="select" value={form.kind} onChange={(e) => patch({ kind: e.target.value as McpDraft["kind"] })}>
              {Object.entries(connections).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {http ? (
          <>
            <label>
              Streamable HTTP URL
              <input className="input" placeholder="https://example.org/mcp" value={form.url} onChange={(e) => patch({ url: e.target.value.trim() })} />
            </label>
            <p>Uses the session network. Use HTTPS for private data. For OAuth, open /mcp in Terminal.</p>
          </>
        ) : (
          <>
            <p>
              {form.kind === "managed"
                ? "Runs in a separate container with the session’s template and network. No workspace, linked folders or model credentials."
                : "Runs alongside pi with the same files, installed tools and network access. Only enable commands you trust."}
            </p>
            <label>
              Executable
              <input className="input mono" placeholder="node" value={form.command} onChange={(e) => patch({ command: e.target.value })} />
            </label>
            <label>
              {jsonArgs ? "Arguments as a JSON array" : "Arguments, one per line"}
              <textarea
                className="textarea"
                rows={3}
                placeholder={form.kind === "session" ? "/workspace/server.mjs" : "/opt/server.mjs"}
                value={args}
                onChange={(e) => setArgs(e.target.value)}
              />
            </label>
            <div className="mcp-grid">
              <label>
                Working directory
                <input
                  className="input mono"
                  value={form.cwd}
                  placeholder={form.kind === "session" ? "/workspace" : "/tmp"}
                  onChange={(e) => patch({ cwd: e.target.value })}
                />
              </label>
              <label>
                Required template
                <select className="select" value={form.templateId ?? ""} onChange={(e) => patch({ templateId: e.target.value || undefined })}>
                  <option value="">Any template</option>
                  {form.templateId && !catalog?.templates.some((t) => t.id === form.templateId) && (
                    <option value={form.templateId}>Unavailable template</option>
                  )}
                  {catalog?.templates.map((t) => (
                    <option value={t.id} key={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p>Install required software under Container templates. When a template is selected, only sessions using it can run this server.</p>
          </>
        )}
        <div className="mcp-grid">
          <label>
            Tool discovery
            <select className="select" value={form.exposure} onChange={(e) => patch({ exposure: e.target.value as McpDraft["exposure"] })}>
              {Object.entries(modes).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Timeout in seconds
            <input className="input" type="number" min={1} max={3600} value={form.timeout || ""} onChange={(e) => patch({ timeout: Number(e.target.value) })} />
          </label>
        </div>
        <p>{descriptions[form.exposure]}</p>
        <div className="row wrap">
          <strong className="grow">{http ? "HTTP headers" : "Environment variables"}</strong>
          <button className="btn sm" onClick={() => credentials([...rows, { key: "", value: "", saved: false }])}>
            <Plus size={14} />
            {http ? "Add header" : "Add variable"}
          </button>
        </div>
        {changed && rows.some((row) => row.saved && !valueFor(row)) && (
          <p>For a different destination, re-enter or remove each saved credential. Switch back to keep the original values.</p>
        )}
        {rows.map((r, i) => (
          <div key={i} className="mcp-secret">
            <input
              aria-label={"Name " + (i + 1)}
              className="input sm mono"
              placeholder={http ? "Authorization" : "API_TOKEN"}
              value={r.key}
              readOnly={r.saved}
              onChange={(e) => credentials(rows.map((x, j) => (i === j ? { ...x, key: e.target.value } : x)))}
            />
            <input
              aria-label={"Private value " + (i + 1)}
              type="password"
              autoComplete="new-password"
              className="input sm"
              placeholder={r.saved ? (changed ? "Re-enter value" : "Saved · replace") : http ? "Bearer …" : "Value"}
              value={valueFor(r)}
              onChange={(e) => credentials(rows.map((x, j) => (i === j ? { ...x, value: e.target.value, destination } : x)))}
            />
            <button className="icon-btn" aria-label={"Remove credential " + (i + 1)} onClick={() => remove(r)}>
              <Trash2 size={15} />
            </button>
          </div>
        ))}
        <p>
          Values are stored in the profile in plain text and omitted from server exports and duplicates.{" "}
          {form.kind === "managed"
            ? "Only the separate server receives these values."
            : "Enabled sessions receive them. Trust all extensions in those sessions."}{" "}
          Keep secrets out of URLs and arguments.
        </p>
        <div className="row">
          <strong className="grow">Enable by default in this profile</strong>
          <Toggle label="Enable by default" on={form.enabled} onChange={(enabled) => patch({ enabled })} />
        </div>
        <p>Enabling a server starts it automatically with matching sessions. To try it in one session, leave this off and enable it there.</p>
        {error && (
          <div role="alert" ref={alert} tabIndex={-1} className="banner warn">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

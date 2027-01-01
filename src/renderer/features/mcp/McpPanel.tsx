import { useEffect, useRef, useState, type ReactNode } from "react";
import { Box, Copy, Download, Globe, KeyRound, Pencil, Plug, Plus, RefreshCw, Terminal, Trash2, Upload } from "lucide-react";
import { mcpNamespace, type McpStatus, type McpServer, type McpChange } from "@shared/mcp";
import { isMcpTool, toolDecision } from "@shared/policy";
import type { PermissionTree } from "@shared/ipc";
import type { SessionSummary } from "@shared/types";
import { Toggle, Spinner } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { useApp } from "../../stores/app";
import { toast, useUi } from "../../stores/ui";
import { call, invoke } from "../../lib/api";
import { manageTemplates, useTemplates } from "../container/TemplateSettings";
import { ServerEditor, connections, modes, type Editor } from "./ServerEditor";
import "./mcp.css";

const builtIn = "builtin:mcp";
type Switch = "extensions" | "mcp";
type Props = {
  session?: SessionSummary;
  tree: PermissionTree;
  reloadPermissions: () => void;
  only: boolean;
  filter: string;
  toggle: (key: Switch, id: string, value: boolean) => Promise<void>;
  reset: (key: Switch, id: string) => ReactNode;
  tool: (name: string, description?: string) => ReactNode;
};

function useLiveServers(profileId: string, session?: SessionSummary) {
  const [status, set] = useState<McpStatus | null>();
  const [revision, refresh] = useState(0);
  const [pending, test] = useState("");
  const [confirmed, setConfirmed] = useState<{ sessionId: string; name: string }>();
  const id = session?.id;
  const running = !!session && session.driver !== "none" && !["starting", "paused"].includes(session.status);
  useEffect(() => {
    if (!confirmed) return;
    const timer = setTimeout(() => setConfirmed(undefined), 4500);
    return () => clearTimeout(timer);
  }, [confirmed]);
  useEffect(() => {
    let current = true,
      timer: ReturnType<typeof setTimeout>;
    if (!id || !running) {
      set(undefined);
      return;
    }
    const update = async () => {
      try {
        const result = await invoke("mcp:status", { profileId, sessionId: id });
        if (current) set(result);
      } catch {
        if (current) set(null);
      }
      if (current) timer = setTimeout(update, 4500);
    };
    void update();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [id, profileId, running, revision]);
  const check = async (reconnect?: string) => {
    if (!session || pending) return;
    const sessionId = session.id;
    setConfirmed(undefined);
    test(reconnect ?? "*");
    try {
      if (session.driver === "none") await invoke("session:start", { sessionId });
      const result = await invoke("mcp:status", { profileId, sessionId, reconnect });
      set(result);
      if (reconnect) {
        const found = result?.servers.find((s) => s.name === reconnect);
        if (found?.state === "connected") setConfirmed({ sessionId, name: reconnect });
        else toast("error", reconnect + " did not connect", "Check /mcp in Terminal for details.");
      }
    } catch (error) {
      toast("error", "Could not check MCP", (error as Error).message);
    } finally {
      test("");
      refresh((v) => v + 1);
    }
  };
  return { status, pending, check, connected: confirmed?.sessionId === id ? confirmed?.name : undefined };
}

export function McpPanel({ session, tree, reloadPermissions, only, filter, toggle, reset, tool }: Props) {
  const profileId = useApp((s) => s.state?.activeProfile?.id)!;
  const [library, set] = useState<McpServer[] | null>();
  const [editor, edit] = useState<Editor>();
  const [imported, setImported] = useState(false);
  const [busy, working] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const { catalog } = useTemplates();
  const { status, pending, check, connected } = useLiveServers(profileId, session);
  const { effective, override, inventory } = tree;
  const enabled = effective.extensions[builtIn] ?? inventory.extensions.find((e) => e.id === builtIn)?.enabledInPi ?? true;
  const host = session?.runtime === "host";
  const stopped = session?.driver === "none";
  const manage = !session;
  const live = status?.servers ?? [];
  const matches = (s: string) => s.toLowerCase().includes(filter);
  const matchesTool = (name: string) => !only || override?.tools?.[name] !== undefined;
  const tools = Array.from(
    new Set(
      [...(status?.tools ?? []), ...inventory.tools.map((t) => t.name), ...Object.keys(effective.tools)].filter(
        (t) => t !== "mcp__*" && isMcpTool(t) && matchesTool(t),
      ),
    ),
  );
  useEffect(() => {
    let current = true;
    void call("mcp:list", { profileId }, "Could not open MCP settings").then((r) => {
      if (current) set(r ?? null);
    });
    return () => {
      current = false;
    };
  }, [profileId]);
  const save = async (action: McpChange) => {
    setImported(false);
    working(true);
    try {
      set(await invoke("mcp:change", { profileId, action }));
      reloadPermissions();
    } finally {
      working(false);
    }
  };
  const change = async (action: McpChange) => {
    try {
      await save(action);
    } catch (e) {
      toast("error", "Could not update MCP settings", (e as Error).message);
    }
  };
  const importFile = async (f: File) => {
    if (f.size > 2 * 1024 * 1024) return toast("error", "Choose an MCP file smaller than 2 MB.");
    try {
      await save({ type: "import", json: await f.text() });
      setImported(true);
    } catch (e) {
      toast("error", "Could not import MCP servers", (e as Error).message);
    }
  };
  const remove = async (s: McpServer) => {
    if (
      await confirmDialog({
        title: "Remove " + s.name + "?",
        message: "Remove this server and its saved credentials from this profile. Active sessions apply changes after their current work.",
        danger: true,
        confirmLabel: "Remove server",
      })
    )
      await change({ type: "remove", id: s.id, revision: s.revision });
  };
  const switchServer = async (s: McpServer, on: boolean) => {
    if (session) await toggle("mcp", s.id, on);
    else await change({ type: "save", edit: s, draft: { ...s, enabled: on }, values: Object.fromEntries(s.keys.map((key) => [key, null])) });
  };
  if (library === null)
    return (
      <div role="alert" className="banner warn">
        Could not read the MCP library. Restore pico-mcp.json in this profile or move the damaged file aside. Other chat tools remain available.
      </div>
    );
  if (!library) return <Spinner />;
  const names = new Set([...(host ? [] : library.map((s) => s.name)), ...live.map((s) => s.name)]);
  const owners = new Map(inventory.tools.map((t) => [t.name, t.mcpNamespace]));
  for (const tool of status?.tools ?? []) owners.set(tool, status?.toolNamespaces?.[tool]);
  const namespaces = new Set([...names].map(mcpNamespace));
  const other = tools.filter((t) => !namespaces.has(owners.get(t) ?? ""));
  const lock =
    !!pending || !!session?.workInProgress || (!!session?.pendingMountChange && !stopped) || session?.status === "paused" || session?.status === "starting";
  return (
    <>
      <section className="perm-section mcp-panel">
        <div className="perm-head">
          <Plug size={16} />
          <h3 className="grow">{session ? "MCP connections" : "MCP servers"}</h3>
          {manage ? (
            <>
              <input
                ref={file}
                hidden
                type="file"
                accept=".json,application/json"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void importFile(f);
                }}
              />
              <button className="btn sm" disabled={busy} onClick={() => file.current?.click()}>
                <Upload size={14} />
                Import
              </button>
              <button className="btn sm primary" disabled={busy} onClick={() => edit({})}>
                <Plus size={14} />
                Add server
              </button>
            </>
          ) : (
            <>
              <button className="btn sm" onClick={() => useUi.getState().navigate({ kind: "page", page: "settings", section: "mcp" })}>
                Manage servers
              </button>
              {enabled && (
                <button
                  className="btn sm"
                  disabled={!!pending || !!session.archived || session.status === "paused" || session.status === "starting"}
                  onClick={() => void check()}
                >
                  <RefreshCw size={13} />
                  {pending === "*" ? "Checking…" : stopped ? "Start & check" : "Refresh"}
                </button>
              )}
            </>
          )}
        </div>
        {manage && imported && (
          <div className="mcp-help" role="status">
            <strong>Imported servers are off</strong>. Review the commands and credentials before enabling them.
          </div>
        )}
        {(!only || override?.extensions?.[builtIn] !== undefined) && matches("Built-in MCP support") && (
          <div className="perm-row">
            <div className="perm-label">
              <span>Built-in MCP support</span>
              <span className="perm-desc">
                {manage
                  ? "Defaults for container sessions. Review software in Container templates."
                  : "Server changes apply when pi is idle. Switching off disconnects servers after current work."}
              </span>
            </div>
            {reset("extensions", builtIn)}
            <Toggle label="Enable MCP" on={enabled} onChange={(v) => void toggle("extensions", builtIn, v)} />
          </div>
        )}
        {manage && (
          <div className="mcp-help">
            Choose a session in Settings → MCP to test its connections.{" "}
            <button className="btn xs" onClick={manageTemplates}>
              Container templates
            </button>
          </div>
        )}
        {host && <p className="mcp-help">Host sessions use pi’s own MCP settings. Profile commands run only in containers.</p>}
        {session && enabled && !stopped && (
          <div className="mcp-help" role="status">
            {status === undefined
              ? "Waiting for pi…"
              : !status
                ? "Status unavailable. Resume pi or refresh."
                : !status.available
                  ? "Built-in manager unavailable. Check your extensions."
                  : status.invalid
                    ? "Check the configuration in /mcp."
                    : live.filter((s) => s.state === "connected").length + " of " + live.length + " connected · Open /mcp in Terminal for sign-in and details."}
          </div>
        )}
        {!names.size && manage && (
          <div className="mcp-empty">
            <Plug size={25} />
            <strong>Connect a tool or service</strong>
            <span>Run a program in a container or connect to a remote HTTP server. Import an existing mcp.json to get started.</span>
          </div>
        )}
        {!names.size && session && !host && (
          <p className="mcp-help">No profile servers. Add one under Manage servers. Session and extension connections appear while pi runs.</p>
        )}
        {[...names].map((name) => {
          const server = host ? undefined : library.find((s) => s.name === name);
          const info = live.find((s) => s.name === name);
          const on = server ? (effective.mcp?.[server.id] ?? server.enabled) : !!info;
          const template = server?.templateId;
          const mismatch = !!(session && template && session.template?.id !== template);
          const label = template && (catalog?.templates.find((t) => t.id === template)?.name ?? "Unavailable template");
          const Icon = server?.kind === "managed" ? Box : server?.kind === "http" ? Globe : Terminal;
          const owner = mcpNamespace(name);
          const list = tools.filter((t) => owners.get(t) === owner && (matches(name) || matches(t)));
          const overridden = server && override?.mcp?.[server.id] !== undefined;
          if (!list.length && (!matches(name) || (only && !overridden))) return null;
          const state = !enabled
            ? "MCP off"
            : (info?.state ?? (!on ? "Off" : mismatch ? "Other template" : manage ? "Default on" : stopped ? "Stopped" : "Pending"));
          const access = info?.exposure ?? server?.exposure;
          const required = access === "codemode" ? "codemode" : access === "deferred" ? "tool_search" : undefined;
          return (
            <div key={name} className="mcp-entry">
              <div className={"perm-row" + (overridden ? " over" : "")}>
                <Icon className="perm-icon" size={16} />
                <div className="perm-label">
                  <span>{name}</span>
                  <span className="perm-desc">
                    {server ? connections[server.kind] : "Session or extension"}
                    {access && " · " + (modes[access as keyof typeof modes] ?? access)}
                    {label && " · " + label}
                  </span>
                </div>
                <span className="mcp-state" data-state={state} role="status">
                  {pending === name ? "Testing…" : state === "connected" && connected === name ? name + " connected" : state}
                </span>
                {server && (
                  <>
                    {reset("mcp", server.id)}
                    <Toggle disabled={busy} label={"Enable server " + name} on={on} onChange={(v) => void switchServer(server, v)} />
                  </>
                )}
              </div>
              {mismatch && on && <div className="mcp-help">Requires {label}. Choose this template in the session’s Container tab.</div>}
              {info && ["failed", "disconnected", "needs sign-in"].includes(info.state) && (
                <div className="mcp-help">
                  {info.state === "needs sign-in"
                    ? "Sign in with /mcp login " + name + "."
                    : server?.kind === "http"
                      ? "Check the URL, credentials and session network."
                      : "Check the executable and its dependencies in the container template."}
                </div>
              )}
              {required && enabled && on && toolDecision(effective, required) === "deny" && (
                <div className="mcp-help">Enable {required} in Permissions → Extensions to use these tools.</div>
              )}
              <div className="mcp-actions">
                {list.length > 0 && (
                  <span className="muted">
                    {info?.count ?? list.length} {list.length === 1 ? "tool" : "tools"}
                  </span>
                )}
                {server && manage && (
                  <>
                    {!!server.keys.length && (
                      <span className="row muted">
                        <KeyRound size={12} />
                        {server.keys.length} saved
                      </span>
                    )}
                    <span className="grow" />
                    <button className="btn xs" disabled={busy} onClick={() => edit({ server })}>
                      <Pencil size={12} />
                      Edit
                    </button>
                    <button
                      className="icon-btn sm"
                      disabled={busy}
                      title="Duplicate without credentials"
                      aria-label={"Duplicate " + name}
                      onClick={() => edit({ server, duplicate: true })}
                    >
                      <Copy size={14} />
                    </button>
                    <button
                      className="icon-btn sm"
                      disabled={busy}
                      title="Export without headers or environment values"
                      aria-label={"Export " + name}
                      onClick={() => void call("mcp:export", { id: server.id, profileId })}
                    >
                      <Download size={14} />
                    </button>
                    <button
                      className="icon-btn sm danger"
                      disabled={busy}
                      title="Remove server"
                      aria-label={"Remove " + name}
                      onClick={() => void remove(server)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </>
                )}
                {info && info.state !== "disabled" && (
                  <button
                    className="btn xs"
                    disabled={lock && pending !== name}
                    aria-disabled={pending === name || undefined}
                    onClick={() => !lock && void check(name)}
                    aria-label={"Test and reconnect " + name}
                  >
                    {pending === name ? "Testing…" : "Test & reconnect"}
                  </button>
                )}
              </div>
              {!!list.length && (
                <details className="mcp-tools" open={!!filter || only || undefined}>
                  <summary>Tool permissions</summary>
                  {list.map((t) => tool(t))}
                </details>
              )}
            </div>
          );
        })}
      </section>
      <section className="perm-section">
        <div className="perm-head">
          <h3>Tool access</h3>
        </div>
        {matchesTool("mcp__*") &&
          matches("Other MCP tools default fallback") &&
          tool("mcp__*", "Applies to new tools and resources without an individual rule.")}
        {other.filter(matches).map((t) => tool(t))}
      </section>
      {editor && <ServerEditor editor={editor} close={() => edit(undefined)} catalog={catalog} save={save} />}
    </>
  );
}

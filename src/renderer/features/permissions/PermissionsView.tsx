import { Instructions } from "../session/Instructions";
import { ModelAccess } from "./ModelAccess";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, FileText, Info, Puzzle, RefreshCw, RotateCcw, Sparkles, Terminal, Wrench } from "lucide-react";
import type { PermissionTree } from "@shared/ipc";
import type { Decision, InventoryExtension } from "@shared/types";
import { isMcpTool, toolDecision, mergePolicy, permissionPatch, type PermissionEdit } from "@shared/policy";
import { McpPanel } from "../mcp/McpPanel";
import type { McpStatus } from "@shared/mcp";
import { call, invoke } from "../../lib/api";
import { useApp } from "../../stores/app";
import { Segmented, Spinner, Toggle } from "../../components/primitives";
import { SkillLibrary } from "../skills/SkillLibrary";
import { effectivePico, localActions, type LocalAction } from "@shared/collaboration";
import { useCollaboration } from "../../stores/collaboration";
import type { FileRoot, Policy, SessionSummary } from "@shared/types";
import { PicoPermissions } from "./PicoPermissions";
import "./permissions.css";

const DECISIONS = [
  { value: "allow" as Decision, label: "Allow", className: "allow", title: "Run without asking" },
  { value: "ask" as Decision, label: "Ask", className: "ask", title: "Ask for approval every time" },
  { value: "deny" as Decision, label: "Off", className: "deny", title: "Tool is disabled / blocked" },
];

type MapKey = "tools" | "extensions" | "skills" | "prompts" | "mcp";

export function PermissionTreeEditor({ sessionId, mcpOnly = false }: { sessionId: string | null; mcpOnly?: boolean }) {
  const session = useApp((s) => (sessionId ? s.sessions.find((x) => x.id === sessionId) : undefined));
  const [instructions, setInstructions] = useState(false);
  const [category, setCategory] = useState<"Pi" | "Extensions" | "MCP" | "Pico">(mcpOnly ? "MCP" : "Pi");
  const [library, setLibrary] = useState(false);
  const [query, search] = useState("");
  const filter = query.trim().toLowerCase();
  const [only, setOnly] = useState(false);
  const [tree, setTree] = useState<PermissionTree | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [needsRestart, setNeedsRestart] = useState(false);
  const [scanning, setScanning] = useState(false);
  const anyRunning = useApp((st) => st.sessions.some((x) => x.status !== "stopped" && x.status !== "error"));

  const revision = useRef(0);
  const load = useCallback(() => {
    const seq = ++revision.current;
    void invoke("policy:get", { sessionId }).then((next) => {
      if (seq === revision.current) setTree(next);
    });
  }, [sessionId]);
  useEffect(load, [load]);

  const toolsByExt = useMemo(() => {
    const m = new Map<string, PermissionTree["inventory"]["tools"]>();
    for (const t of tree?.inventory.tools ?? []) if (!isMcpTool(t.name)) m.set(t.extensionId, [...(m.get(t.extensionId) ?? []), t]);
    return m;
  }, [tree]);
  const commandsByExt = useMemo(() => {
    const m = new Map<string, PermissionTree["inventory"]["commands"]>();
    for (const c of tree?.inventory.commands ?? []) m.set(c.extensionId, [...(m.get(c.extensionId) ?? []), c]);
    return m;
  }, [tree]);

  if (!tree) return <Spinner />;
  const eff = tree.effective;
  const o = tree.override ?? {};
  // Launch-time settings need a restart of running pi processes (this session, or all for defaults).
  const live = sessionId ? !!session && session.status !== "stopped" : anyRunning;

  const edit = async (change: PermissionEdit) => {
    const seq = ++revision.current;
    setTree((current) => {
      if (!current || ("name" in change && (!change.name || Object.hasOwn(Object.prototype, change.name)))) return current;
      const defaults = sessionId ? current.defaults : { ...current.defaults, ...permissionPatch(current.defaults, change) };
      const override = sessionId ? { ...current.override, ...permissionPatch(current.override ?? {}, change) } : null;
      return { ...current, defaults, override, effective: mergePolicy(defaults, override) };
    });
    const next = await call("policy:edit", { sessionId, edit: change }, "Could not update permissions");
    if (seq !== revision.current) return;
    if (next) setTree(next);
    else load();
  };
  const set = async (key: MapKey, name: string, value: Decision | boolean | null, launchTime: boolean) => {
    await edit({ key, name, value });
    if (launchTime && live && (key === "tools" || session?.runtime !== "container")) setNeedsRestart(true);
  };

  const overridden = (key: MapKey, k: string) => !!sessionId && o[key] != null && k in (o[key] as object);
  const resetBtn = (key: MapKey, k: string, launchTime: boolean) =>
    overridden(key, k) ? (
      <button className="icon-btn sm" title="Reset to profile default" aria-label="Reset to profile default" onClick={() => void set(key, k, null, launchTime)}>
        <RotateCcw size={13} />
      </button>
    ) : (
      <span className="reset-spacer" />
    );

  const toolRow = (name: string, description: string | undefined, indent = false) => {
    const d = toolDecision(eff, name);
    const builtinLaunch = ["grep", "find", "ls", "codemode", "tool_search", "read", "bash", "edit", "write"].includes(name);
    return (
      <div key={name} className={`perm-row${indent ? " indent" : ""}${overridden("tools", name) ? " over" : ""}`}>
        <Wrench size={14} className="perm-icon" />
        <div className="perm-label">
          <span className="mono">{name === "mcp__*" ? "Other MCP tools" : name}</span>
          {description && <span className="perm-desc ellipsis">{description}</span>}
        </div>
        {resetBtn("tools", name, builtinLaunch)}
        <Segmented
          size="sm"
          className="tri"
          label={`Permission for ${name}`}
          value={d}
          options={DECISIONS}
          onChange={(v) => void set("tools", name, v, builtinLaunch || v === "deny" || d === "deny")}
        />
      </div>
    );
  };

  const skillRow = (sk: PermissionTree["inventory"]["skills"][number], indent = false) => (
    <div key={sk.id} className={`perm-row${indent ? " indent" : ""}${overridden("skills", sk.id) ? " over" : ""}`}>
      <Sparkles size={14} className="perm-icon" />
      <div className="perm-label">
        <span className="mono">/skill:{sk.name}</span>
        <span className="perm-desc ellipsis">{sk.description || sk.source}</span>
      </div>
      {resetBtn("skills", sk.id, true)}
      <Toggle label={`Enable skill ${sk.name}`} on={eff.skills[sk.id] ?? sk.enabledInPi} onChange={(v) => void set("skills", sk.id, v, true)} />
    </div>
  );
  const promptRow = (pr: PermissionTree["inventory"]["prompts"][number], indent = false) => (
    <div key={pr.id} className={`perm-row${indent ? " indent" : ""}${overridden("prompts", pr.id) ? " over" : ""}`}>
      <FileText size={14} className="perm-icon" />
      <div className="perm-label">
        <span className="mono">/{pr.name}</span>
        <span className="perm-desc ellipsis">{pr.source}</span>
      </div>
      {resetBtn("prompts", pr.id, true)}
      <Toggle label={`Enable template ${pr.name}`} on={eff.prompts[pr.id] ?? pr.enabledInPi} onChange={(v) => void set("prompts", pr.id, v, true)} />
    </div>
  );

  // Skills and templates shipped by an extension package are shown inside that extension.
  const ownerOf = new Map<string, string>();
  for (const e of tree.inventory.extensions) if (e.origin === "package" && !ownerOf.has(e.source)) ownerOf.set(e.source, e.id);
  const ownedSkills = (extId: string) => tree.inventory.skills.filter((x) => ownerOf.get(x.source) === extId);
  const ownedPrompts = (extId: string) => tree.inventory.prompts.filter((x) => ownerOf.get(x.source) === extId);
  const looseSkills = tree.inventory.skills.filter((x) => !ownerOf.has(x.source));
  const loosePrompts = tree.inventory.prompts.filter((x) => !ownerOf.has(x.source));

  const extEnabled = (e: InventoryExtension) => eff.extensions[e.id] ?? e.enabledInPi;
  const match = (k: MapKey, id: string, label: string) => (!only || overridden(k, id)) && (!filter || label.toLowerCase().includes(filter));
  const core = (toolsByExt.get("core") ?? []).filter((t) => match("tools", t.name, t.name + " " + t.description));
  const exts = tree.inventory.extensions.filter((e) => e.id !== "builtin:mcp");

  return (
    <div className={"perm" + (only || filter ? " filtered" : "")}>
      {session && !mcpOnly && <Scope session={session} policy={eff} />}
      <div className="perm-toolbar">
        {!mcpOnly && (
          <Segmented
            label="Permission category"
            value={category}
            options={["Pi", "Extensions", "MCP", "Pico"].map((value) => ({ value: value as typeof category, label: value }))}
            onChange={(v) => {
              setCategory(v);
              search("");
            }}
          />
        )}
        <input
          className="input sm grow"
          type="search"
          aria-label={mcpOnly ? "Search servers and tools" : "Search permissions"}
          placeholder={mcpOnly ? "Search servers and tools" : "Search permissions"}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {!!sessionId && (
          <label className="row">
            <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /> Overrides only
          </label>
        )}
      </div>
      {(only || filter) && (
        <div className="perm-empty no-match">
          No matching {only ? "overrides" : "permissions"} in {category}.
        </div>
      )}
      {category === "Pi" && !only && "system instructions prompt".includes(filter) && (
        <section className="perm-section">
          <div className="perm-row">
            <div className="perm-label">
              <span>System instructions</span>
              <span className="perm-desc">{session ? "Customize this session’s prompt." : "Set the default prompt for sessions in this profile."}</span>
            </div>
            <button className="btn sm" onClick={() => setInstructions(true)}>
              View & edit
            </button>
          </div>
        </section>
      )}
      {instructions && <Instructions sessionId={sessionId} onClose={() => setInstructions(false)} />}
      {category === "Pi" &&
        session?.runtime === "container" &&
        (!only || session.modelAccess?.mode === "selected" || session.modelAccess?.mode === "all") &&
        "model access providers subagents".includes(filter) && <ModelAccess session={session} />}
      {category === "Pico" && <PicoPermissions sessionId={sessionId} filter={filter} only={only} />}
      {category === "MCP" && (
        <McpPanel
          session={session}
          tree={tree}
          reloadPermissions={load}
          filter={filter}
          only={only}
          toggle={(key, id, on) => set(key, id, on, true)}
          reset={(key, id) => resetBtn(key, id, true)}
          tool={toolRow}
        />
      )}
      {session?.pendingMountChange && session.driver !== "none" && (
        <div className="banner warn">Changes apply when pi restarts after the current work. Previously enabled files may still be visible until then.</div>
      )}
      {needsRestart && (
        <div className="banner warn">
          <Info size={16} />
          <span className="grow">
            Some changes (extensions, skills, templates, disabled tools) take effect after restarting pi
            {sessionId ? " for this session" : " in running sessions (busy ones restart after their run)"}.
          </span>
          <button
            className="btn sm primary"
            onClick={async () => {
              if (sessionId) await call("session:restartRuntime", { sessionId }, "Restart failed");
              else await call("sessions:restartRunning", undefined, "Restart failed");
              setNeedsRestart(false);
            }}
          >
            Restart now
          </button>
        </div>
      )}

      {category === "Pi" && (
        <section className="perm-section">
          <div className="perm-head">
            <Terminal size={15} />
            <h3>Built-in tools</h3>
          </div>
          {core.map((t) => toolRow(t.name, t.description))}
          {match("tools", "*", "Any other tool fallback") && (
            <div className={`perm-row${overridden("tools", "*") ? " over" : ""}`}>
              <Wrench size={14} className="perm-icon" />
              <div className="perm-label">
                <span>Any other tool</span>
                <span className="perm-desc">Fallback for new tools. MCP has a separate default.</span>
              </div>
              {resetBtn("tools", "*", false)}
              <Segmented
                size="sm"
                className="tri"
                label="Fallback permission"
                value={toolDecision(eff, "*")}
                options={DECISIONS}
                onChange={(v) => void set("tools", "*", v, false)}
              />
            </div>
          )}
        </section>
      )}

      {category === "Extensions" && (
        <section className="perm-section">
          <div className="perm-head">
            <Puzzle size={15} />
            <h3>Extensions</h3>
            <span className="grow" />
            <button
              className="btn xs"
              disabled={scanning}
              onClick={async () => {
                setScanning(true);
                await call("policy:rescan", undefined, "Rescan failed");
                setScanning(false);
                load();
              }}
            >
              <RefreshCw size={12} /> {scanning ? "Scanning…" : "Rescan"}
            </button>
          </div>
          {!exts.length && <div className="perm-empty">No extensions installed. Install some on the Extensions page.</div>}
          {exts.map((e) => {
            const all = match("extensions", e.id, e.label + " " + e.source) && !only;
            const tools = (toolsByExt.get(e.id) ?? []).filter((t) => all || match("tools", t.name, t.name + " " + t.description));
            const cmds = (commandsByExt.get(e.id) ?? []).filter((t) => all || (!only && t.name.toLowerCase().includes(filter)));
            const skills = ownedSkills(e.id).filter((t) => all || match("skills", t.id, t.name));
            const prompts = ownedPrompts(e.id).filter((t) => all || match("prompts", t.id, t.name));
            const on = extEnabled(e);
            const isOpen = !!filter || only || (open[e.id] ?? false);
            if (
              !match("extensions", e.id, e.label + " " + e.source) &&
              !tools.some((t) => match("tools", t.name, t.name + " " + t.description)) &&
              !skills.some((x) => match("skills", x.id, x.name)) &&
              !prompts.some((x) => match("prompts", x.id, x.name)) &&
              (only || !cmds.some((x) => x.name.toLowerCase().includes(filter)))
            )
              return null;
            return (
              <div key={e.id} className="perm-ext">
                <div className={`perm-row${overridden("extensions", e.id) ? " over" : ""}`}>
                  <button
                    className="icon-btn sm"
                    aria-label={isOpen ? "Collapse" : "Expand"}
                    aria-expanded={isOpen}
                    onClick={() => setOpen({ ...open, [e.id]: !isOpen })}
                  >
                    {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                  <div className="perm-label">
                    <span className="perm-ext-name">{e.label}</span>
                    <span className="perm-desc ellipsis">
                      {e.origin === "builtin" ? "built into pi" : e.source} · {tools.length} tool{tools.length === 1 ? "" : "s"} · {cmds.length} command
                      {cmds.length === 1 ? "" : "s"}
                      {skills.length ? ` · ${skills.length} skill${skills.length === 1 ? "" : "s"}` : ""}
                      {prompts.length ? ` · ${prompts.length} template${prompts.length === 1 ? "" : "s"}` : ""}
                    </span>
                  </div>
                  {resetBtn("extensions", e.id, true)}
                  <Toggle label={`Enable ${e.label}`} on={on} onChange={(v) => void set("extensions", e.id, v, true)} />
                </div>
                {isOpen && (
                  <div className="perm-sub">
                    {!on && session?.runtime === "container" && (
                      <div className="perm-empty">Disabled for this session. Child settings are saved for the next time you enable it.</div>
                    )}
                    {!tools.length && !cmds.length && !skills.length && !prompts.length && (
                      <div className="perm-empty">Nothing reported yet — run a session with this extension enabled (or press Rescan after it ran).</div>
                    )}
                    {tools.map((t) => toolRow(t.name, t.description, true))}
                    {skills.map((x) => skillRow(x, true))}
                    {prompts.map((x) => promptRow(x, true))}
                    {cmds.map((c) => (
                      <div key={c.name} className="perm-row indent cmd">
                        <Terminal size={14} className="perm-icon" />
                        <div className="perm-label">
                          <span className="mono">/{c.name}</span>
                          {c.description && <span className="perm-desc ellipsis">{c.description}</span>}
                        </div>
                        <span className="pill" title="pi dispatches extension commands before any hook, so they follow the extension's on/off switch">
                          follows extension
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {category === "Pi" && (
        <>
          <section className="perm-section">
            {library && (
              <SkillLibrary
                sessionId={sessionId}
                onClose={() => {
                  setLibrary(false);
                  load();
                }}
              />
            )}
            <div className="perm-head skills-head">
              <Sparkles size={15} />
              <h3>Skills</h3>
              <button className="btn sm" onClick={() => setLibrary(true)}>
                Import &amp; manage skills
              </button>
            </div>
            {!looseSkills.length && (
              <div className="perm-empty">
                {tree.inventory.skills.length ? "See the Extensions category for package skills." : "No skills found in this profile."}
              </div>
            )}
            {looseSkills.filter((x) => match("skills", x.id, x.name + " " + x.description)).map((x) => skillRow(x))}
          </section>

          <section className="perm-section">
            <div className="perm-head">
              <FileText size={15} />
              <h3>Prompt templates</h3>
            </div>
            {!loosePrompts.length && (
              <div className="perm-empty">
                {tree.inventory.prompts.length ? "All templates belong to extensions (see above)." : "No prompt templates found in this profile."}
              </div>
            )}
            {loosePrompts.filter((x) => match("prompts", x.id, x.name)).map((x) => promptRow(x))}
            {(!only || o.contextFiles !== undefined) && "context files agents.md claude.md".includes(filter) && (
              <div className="perm-row">
                <FileText size={14} className="perm-icon" />
                <div className="perm-label">
                  <span>Context files</span>
                  <span className="perm-desc">Load AGENTS.md / CLAUDE.md from the workspace</span>
                </div>
                {sessionId && o.contextFiles !== undefined ? (
                  <button className="icon-btn sm" aria-label="Reset to profile default" onClick={() => void edit({ key: "contextFiles", value: null })}>
                    <RotateCcw size={13} />
                  </button>
                ) : (
                  <span className="reset-spacer" />
                )}
                <Toggle
                  label="Load context files"
                  on={eff.contextFiles}
                  onChange={async (v) => {
                    await edit({ key: "contextFiles", value: v });
                    if (live) setNeedsRestart(true);
                  }}
                />
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function Scope({ session, policy }: { session: SessionSummary; policy: Policy }) {
  const sessionId = session.id;
  const profileId = useApp((s) => s.state?.activeProfile?.id)!;
  const [roots, setRoots] = useState<FileRoot[]>(),
    [network, setNetwork] = useState<string>(),
    [mcp, setMcp] = useState<McpStatus>();
  const collaboration = useCollaboration((x) => x.data),
    prefs = collaboration && effectivePico(collaboration, sessionId);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let current = true;
    void invoke("files:roots", { sessionId })
      .then((r) => {
        if (current) setRoots(r);
      })
      .catch(() => {
        if (current) setRoots(undefined);
      });
    if (session.runtime === "container")
      void invoke("session:containerInfo", { sessionId })
        .then((r) => {
          if (current) setNetwork(r.effectiveConfig.network + (r.pending ? " (pending)" : ""));
        })
        .catch(() => {
          if (current) setNetwork(undefined);
        });
    if (session.driver !== "none")
      void invoke("mcp:status", { sessionId, profileId })
        .then((r) => {
          if (current) setMcp(r ?? undefined);
        })
        .catch(() => {
          if (current) setMcp(undefined);
        });
    return () => {
      current = false;
    };
  }, [profileId, sessionId, session.driver, session.runtime, policy, revision]);
  const paths = roots?.filter((r) => r.mode === "rw").map((r) => r.agentPath);
  const ask = Object.keys(policy.tools)
    .filter((key) => policy.tools[key] === "ask")
    .map((key) => (key === "*" ? "other tools" : key === "mcp__*" ? "other MCP tools" : key));
  if (policy.extensions["builtin:mcp"] !== false && !policy.tools["mcp__*"] && toolDecision(policy, "mcp__*") === "ask") ask.push("other MCP tools");
  if (prefs && !prefs.disabled) {
    for (const key of Object.keys(localActions) as LocalAction[]) if (prefs[key] === "ask") ask.push(localActions[key]);
    if (prefs.rules.some((rule) => Object.values(rule).includes("ask"))) ask.push("session coordination");
  }
  return (
    <details className="card" style={{ padding: 12, marginBottom: 10, overflowWrap: "anywhere", fontSize: 13 }}>
      <summary style={{ cursor: "pointer" }}>
        {session.runtime === "host" ? "Host access" : (network ?? "Network unknown")} · {paths?.length ?? "…"} writable paths · {ask.length} ask rules
      </summary>
      <p>
        <b>Writable paths</b> · {paths ? paths.join(", ") || "None" : "Unknown"}
      </p>
      <p>
        <b>Ask first</b> · {ask.join(", ") || "No explicit ask rules"}. Additional checks may apply.
      </p>
      <b>MCP connections</b> · {session.driver === "none" ? "Available while pi runs" : !mcp?.available ? "Unavailable" : mcp.servers.length + " servers"}
      {session.driver !== "none" &&
        mcp?.servers.map(({ name, state, count, exposure }) => (
          <p key={name}>
            {name} · {state} · {count} tools · {exposure}
          </p>
        ))}
      <div>
        <button className="btn xs" onClick={() => refresh((n) => n + 1)}>
          Refresh summary
        </button>
      </div>
    </details>
  );
}
export function PermissionsView({ sessionId }: { sessionId: string }) {
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <div>
          <h2 className="view-title">Permissions for this session</h2>
          <p className="muted view-desc">
            Values come from the profile defaults (Settings → Permissions). Changes here override them for this session only — highlighted rows are overridden.
            Tool decisions apply instantly, even mid-run.
          </p>
        </div>
        <PermissionTreeEditor sessionId={sessionId} />
      </div>
    </div>
  );
}

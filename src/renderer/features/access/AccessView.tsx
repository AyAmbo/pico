import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, FilePlus, FolderOpen, FolderPlus, HardDrive, RotateCcw, ShieldCheck, Trash2 } from "lucide-react";
import type { PermissionTree } from "@shared/ipc";
import type { Grant, SessionSummary } from "@shared/types";
import { call, invoke } from "../../lib/api";
import { Segmented, Spinner } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import "./access.css";

/** Grants editor. sessionId = null edits the profile defaults. */
export function GrantsEditor({ sessionId, session }: { sessionId: string | null; session?: SessionSummary }) {
  const [tree, setTree] = useState<PermissionTree | null>(null);
  const reload = useCallback(() => {
    void invoke("policy:get", { sessionId }).then(setTree);
  }, [sessionId]);
  useEffect(reload, [reload]);
  // A failed save may still have changed something (e.g. saved, but a stop was not confirmed): re-read.
  const apply = (t: PermissionTree | undefined) => (t ? setTree(t) : reload());
  if (!tree) return <Spinner />;
  const eff = tree.effective;
  const defaultIds = new Set(tree.defaults.grants.map((g) => g.id));
  const removed = new Set(tree.override?.grantsRemoved ?? []);
  const inheritedRemoved = sessionId ? tree.defaults.grants.filter((g) => removed.has(g.id)) : [];
  const container = session ? session.runtime === "container" : true;

  const add = async (kind: "folder" | "file") => {
    const picked =
      kind === "folder"
        ? await invoke("app:pickDirectory", { title: "Give the agent access to a folder" })
        : (await invoke("app:pickFiles", { title: "Give the agent access to files" }))[0];
    if (!picked) return;
    const t = await call("grants:add", { sessionId, hostPath: picked, mode: "ro" }, "Could not grant access");
    apply(t);
  };

  const row = (g: Grant, inherited: boolean) => {
    const foreign = g.active === false;
    return (
      <div key={g.id} className={`grant${foreign ? " foreign" : ""}`}>
        <FolderOpen size={18} className="grant-icon" />
        <div className="grow">
          <div className="mono ellipsis grant-path" title={g.hostPath}>
            {g.hostPath}
          </div>
          <div className="grant-sub">
            {container ? (
              <>
                mounted at <span className="mono">/grants/{g.name}</span>
              </>
            ) : (
              "same path on the host"
            )}
            {inherited && <span className="pill">profile default</span>}
            {foreign && (
              <span className="pill warn">
                <AlertTriangle size={11} /> not approved on this computer — inactive
              </span>
            )}
          </div>
        </div>
        {foreign ? (
          <button
            className="btn sm"
            onClick={async () => apply(await call("grants:update", { sessionId, grantId: g.id, reapprove: true }, "Could not approve"))}
          >
            <ShieldCheck size={14} /> Approve here
          </button>
        ) : (
          <Segmented
            label="Access mode"
            size="sm"
            value={g.mode}
            options={[
              { value: "ro", label: "Read-only" },
              { value: "rw", label: "Read & write" },
            ]}
            onChange={async (mode) => apply(await call("grants:update", { sessionId, grantId: g.id, mode }, "Could not update"))}
          />
        )}
        <button
          className="icon-btn"
          aria-label="Remove access"
          title="Remove access"
          onClick={async () => {
            if (
              await confirmDialog({ title: "Remove access?", message: `The agent will lose access to ${g.hostPath}.`, confirmLabel: "Remove", danger: true })
            ) {
              const t = await call("grants:remove", { sessionId, grantId: g.id }, "Could not remove");
              apply(t);
            }
          }}
        >
          <Trash2 size={15} />
        </button>
      </div>
    );
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="grant ws">
        <HardDrive size={18} className="grant-icon" />
        <div className="grow">
          <b>Workspace</b>
          <div className="grant-sub">
            {container ? <span className="mono">/workspace</span> : "session workspace folder"} — the agent&apos;s private virtual file system
          </div>
        </div>
        <Segmented
          label="Workspace mode"
          size="sm"
          value={eff.workspaceMode}
          options={[
            { value: "ro", label: "Read-only" },
            { value: "rw", label: "Read & write" },
          ]}
          onChange={async (mode) => {
            const t = sessionId
              ? await call("policy:setOverride", { sessionId, override: { ...(tree.override ?? {}), workspaceMode: mode } })
              : await call("policy:setDefault", { patch: { workspaceMode: mode } });
            apply(t);
          }}
        />
      </div>
      {eff.grants.map((g) => row(g, !!sessionId && defaultIds.has(g.id) && !(tree.override?.grantsAdded ?? []).some((x) => x.id === g.id)))}
      {inheritedRemoved.map((g) => (
        <div key={g.id} className="grant removed">
          <FolderOpen size={18} className="grant-icon" />
          <div className="grow">
            <div className="mono ellipsis grant-path">{g.hostPath}</div>
            <div className="grant-sub">profile default — removed for this session</div>
          </div>
          <button
            className="btn sm"
            onClick={async () => {
              const t = await call("policy:setOverride", {
                sessionId: sessionId as string,
                override: { ...(tree.override ?? {}), grantsRemoved: (tree.override?.grantsRemoved ?? []).filter((x) => x !== g.id) },
              });
              apply(t);
            }}
          >
            <RotateCcw size={14} /> Restore
          </button>
        </div>
      ))}
      <div className="row wrap">
        <button className="btn primary" onClick={() => void add("folder")}>
          <FolderPlus size={15} /> Give access to a folder…
        </button>
        <button className="btn" onClick={() => void add("file")}>
          <FilePlus size={15} /> Give access to a file…
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          New access is read-only; switch to read &amp; write if needed.
        </span>
      </div>
    </div>
  );
}

export function AccessView({ sessionId, session }: { sessionId: string; session: SessionSummary }) {
  return (
    <div className="view-scroll">
      <div className="view-inner">
        <div>
          <h2 className="view-title">Folder access</h2>
          <p className="muted view-desc">
            Grant real folders or files to this session or take access away at any time.
            {session.runtime === "container"
              ? " Removing access (or making it read-only) takes effect immediately — a running agent is interrupted while the container is updated. New access is added when the agent is idle."
              : " Host sessions rely on pico's tool checks only (shell commands are not sandboxed)."}
          </p>
        </div>
        {session.pendingMountChange && (
          <div className="banner warn">
            <AlertTriangle size={16} />
            <span className="grow">Mount changes are waiting for the agent to finish its current run.</span>
            <button className="btn sm" onClick={() => void call("session:applyMounts", { sessionId, interrupt: true }, "Could not apply")}>
              Apply now (interrupts)
            </button>
          </div>
        )}
        <GrantsEditor sessionId={sessionId} session={session} />
      </div>
    </div>
  );
}

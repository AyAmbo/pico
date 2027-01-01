import { useState } from "react";
import { FolderOpen, FolderSync } from "lucide-react";
import { groupFor, type GroupWorkspace, type SharedMode } from "@shared/collaboration";
import type { SessionSummary } from "@shared/types";
import { Toggle } from "../../components/primitives";
import { useApp } from "../../stores/app";
import { changePico, workspaceSettings, useCollaboration } from "../../stores/collaboration";

function Mode({ label, value, onChange, disabled }: { label: string; value: SharedMode; onChange: (mode: SharedMode) => void; disabled?: boolean }) {
  return (
    <select className="select sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as SharedMode)} disabled={disabled}>
      <option value="off">Off</option>
      <option value="ro">Read-only</option>
      <option value="rw">Read &amp; write</option>
    </select>
  );
}

function setMember(ws: GroupWorkspace, id: string, mode: SharedMode) {
  const access = { ...ws.access };
  if (mode === "off") delete access[id];
  else access[id] = mode;
  return { ...ws, access };
}

export function WorkspaceFields({ value, members, onChange }: { value?: GroupWorkspace; members: string[]; onChange: (workspace: GroupWorkspace) => void }) {
  const sessions = useApp((s) => s.sessions);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const containers = members.flatMap((id) => {
    const s = byId.get(id);
    return s?.runtime === "container" ? [s] : [];
  });
  const all = (mode: SharedMode) => (mode === "off" ? {} : Object.fromEntries(containers.map((s) => [s.id, mode])));
  const toggle = (enabled: boolean) => onChange(value ? { ...value, enabled } : { enabled, notify: true, defaultMode: "ro", access: all("ro") });
  return (
    <section className="group-workspace">
      <div className="row">
        <FolderSync className="grant-icon" size={18} />
        <strong className="grow">Shared workspace</strong>
        <Toggle label="Shared workspace" on={!!value?.enabled} onChange={toggle} />
      </div>
      <p className="muted">
        {value && !value.enabled ? (
          "Turning off sharing clears member access. Files stay in this profile."
        ) : (
          <>
            Give container sessions a common folder at <code>/shared</code>. Each keeps its own <code>/workspace</code>.
          </>
        )}
      </p>
      {value?.enabled && (
        <>
          <div className="row wrap">
            <span className="grow">New members</span>
            <Mode label="New members" value={value.defaultMode} onChange={(defaultMode) => onChange({ ...value, defaultMode })} />
          </div>
          {!!containers.length && (
            <div className="group-members">
              <div className="row wrap">
                <strong className="grow">Current members</strong>
                <button className="btn xs" type="button" onClick={() => onChange({ ...value, access: all(value.defaultMode) })}>
                  Apply default to all
                </button>
              </div>
              {containers.map((s) => (
                <div className="row wrap" key={s.id}>
                  <span className="ellipsis grow" title={s.title}>
                    {s.title}
                    {s.archived ? " · Archived" : ""}
                  </span>
                  <Mode label={`Access for ${s.title}`} value={value.access[s.id] ?? "off"} onChange={(mode) => onChange(setMember(value, s.id, mode))} />
                </div>
              ))}
            </div>
          )}
          {members.some((id) => byId.get(id)?.runtime === "host") && (
            <p className="muted">Host sessions have no group mounts. Their shells run directly on your computer.</p>
          )}
          <div className="row">
            <span className="grow">
              Tell agents about <code>/shared</code>
            </span>
            <Toggle label="Tell agents about /shared" on={value.notify} onChange={(notify) => onChange({ ...value, notify })} />
          </div>
          <p className="muted">Writers can change or delete files for everyone. Changing access can recreate containers and stop background commands.</p>
        </>
      )}
    </section>
  );
}

export function SharedAccess({ session }: { session: SessionSummary }) {
  const group = useCollaboration((s) => s.data && groupFor(s.data, session.id));
  const [saving, setSaving] = useState(false);
  if (!group || session.runtime !== "container") return null;
  const ws = group.workspace;
  return (
    <div className="grant">
      <FolderOpen size={18} className="grant-icon" />
      <div className="grow">
        <b>Shared workspace</b>
        <div className="grant-sub">
          <span className="ellipsis" title={group.name}>
            {group.name}
          </span>
          {ws?.enabled ? <code>/shared</code> : "Sharing is off"}
        </div>
      </div>
      {ws?.enabled && (
        <Mode
          label="Group workspace access"
          value={ws.access[session.id] ?? "off"}
          disabled={saving}
          onChange={async (mode) => {
            setSaving(true);
            try {
              await changePico({ kind: "group", id: group.id, patch: { workspace: setMember(ws, session.id, mode) } });
            } finally {
              setSaving(false);
            }
          }}
        />
      )}
      <button className="btn sm" disabled={saving} onClick={() => workspaceSettings(group.id)}>
        Group settings
      </button>
    </div>
  );
}

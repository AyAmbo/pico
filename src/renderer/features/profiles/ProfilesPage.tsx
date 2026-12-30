import { Check, Copy, FolderInput, FolderOpen, Pencil, Plus, Trash2, Users } from "lucide-react";
import { call, invoke } from "../../lib/api";
import { deleteViaTrash } from "../../lib/delete";
import { useApp } from "../../stores/app";
import { confirmDialog, promptDialog } from "../../components/dialogs";
import { SidebarToggle, switchProfile } from "../sidebar/Sidebar";
import "./profiles.css";

export function ProfilesPage() {
  const state = useApp((s) => s.state);
  if (!state) return null;
  const active = state.activeProfile?.id;
  return (
    <>
      <div className="page-head">
        <SidebarToggle />
        <Users size={18} className="accent-text" />
        <h1 className="grow">Profiles</h1>
        <button
          className="btn sm"
          onClick={async () => {
            const dir = await invoke("app:pickDirectory", { title: "Import a profile folder (or a pi agent folder)" });
            if (dir) await call("profiles:import", { path: dir }, "Import failed");
          }}
        >
          <FolderInput size={14} /> Import folder…
        </button>
        <button
          className="btn sm primary"
          onClick={async () => {
            const name = await promptDialog({ title: "New profile", placeholder: "e.g. Work", confirmLabel: "Create" });
            if (name?.trim()) await call("profiles:create", { name }, "Could not create profile");
          }}
        >
          <Plus size={14} /> New profile
        </button>
      </div>
      <div className="page">
        <div className="page-inner">
          <div className="banner neutral">
            <FolderOpen size={16} />
            <span className="grow">
              Each profile is a self-contained folder in <code>{state.info.dataDir}/profiles</code> with its own pi configuration, credentials, extensions,
              sessions and workspaces. Use <b>Import folder…</b> to copy a closed profile, or quit pico before moving profile folders in your file manager.
              Approve folder access again on a new computer.
            </span>
          </div>
          {!!state.unavailableProfiles?.length && (
            <div className="banner warning" role="alert">
              <div className="grow">
                <b>Some profile folders could not be opened</b>
                <p style={{ overflowWrap: "anywhere" }}>{state.unavailableProfiles.join(", ")}</p>
                Close pico, back up these folders and check their permissions. Restore each damaged profile.json from its own backup, then reopen pico.
              </div>
            </div>
          )}
          <div className="profiles">
            {state.profiles.map((p) => (
              <div key={p.id} className={`profile-card${p.id === active ? " active" : ""}`}>
                <span className="p-avatar big" style={{ background: p.color }}>
                  {p.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="grow">
                  <div className="row">
                    <b className="ellipsis">{p.name}</b>
                    {p.id === active && (
                      <span className="pill accent">
                        <Check size={11} /> active
                      </span>
                    )}
                  </div>
                  <div className="muted mono ellipsis" style={{ fontSize: 12 }}>
                    profiles/{p.folder}
                  </div>
                </div>
                <div className="row">
                  {p.id !== active && (
                    <button className="btn sm primary" onClick={() => void switchProfile(p.id)}>
                      Use
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    title="Rename"
                    aria-label="Rename"
                    onClick={async () => {
                      const name = await promptDialog({ title: "Rename profile", defaultValue: p.name, confirmLabel: "Rename" });
                      if (name?.trim()) await call("profiles:rename", { id: p.id, name }, "Rename failed");
                    }}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Duplicate"
                    aria-label="Duplicate"
                    onClick={() => void call("profiles:duplicate", { id: p.id }, "Duplicate failed")}
                  >
                    <Copy size={15} />
                  </button>
                  <button className="icon-btn" title="Open folder" aria-label="Open folder" onClick={() => void invoke("profiles:reveal", { id: p.id })}>
                    <FolderOpen size={15} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Delete"
                    aria-label="Delete"
                    disabled={state.profiles.length <= 1}
                    onClick={async () => {
                      if (
                        await confirmDialog({
                          title: `Delete profile “${p.name}”?`,
                          message: "The folder (sessions, workspaces, credentials) is moved to the trash and its containers are removed.",
                          confirmLabel: "Delete",
                          danger: true,
                        })
                      )
                        await deleteViaTrash({ channel: "profiles:delete", payload: { id: p.id } }, `The profile “${p.name}”`);
                    }}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}

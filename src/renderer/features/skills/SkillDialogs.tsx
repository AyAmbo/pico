import { useState } from "react";
import { ArchiveRestore, FolderInput, FolderPlus } from "lucide-react";
import { groupLabel, groupParent, groupPath, groupTitle, inGroup, type RemovedSkill, type SkillAction } from "@shared/skills";
import { Modal } from "../../components/primitives";

export type GroupForm =
  { kind: "new"; parent: string; ids: string[] } | { kind: "move"; parent: string; ids: string[] } | { kind: "rename" | "reparent"; from: string };

export const skillCount = (n: number) => n + (n === 1 ? " skill" : " skills");
export const childPath = (parent: string, name: string) => [parent, name.trim()].filter(Boolean).join("/");

interface Actions {
  busy: boolean;
  close: () => void;
  apply: (action: SkillAction, reveal?: string) => Promise<void>;
}

export function GroupDialog({ form, groups, busy, apply, close }: Actions & { form: GroupForm; groups: string[] }) {
  const from = "from" in form ? form.from : undefined;
  const ids = "ids" in form ? form.ids : [];
  const [parent, setParent] = useState("parent" in form ? form.parent : groupParent(form.from));
  const [name, setName] = useState(from ? groupTitle(from) : "");
  const [include, setInclude] = useState(true);
  const moving = form.kind === "move";
  const title = moving
    ? "Move " + skillCount(ids.length)
    : form.kind === "new"
      ? form.parent
        ? "New subgroup"
        : "New group"
      : form.kind === "rename"
        ? "Rename group"
        : "Move group";
  const label = form.kind === "new" ? "Create group" : form.kind === "rename" ? "Save name" : "Move here";
  let problem = "";
  let path = "";
  try {
    path = groupPath(childPath(parent, name));
    if (!moving && !name.trim()) problem = "Enter a group name.";
    else if (path === from) problem = "Choose a different name or destination.";
    else if (name.trim() && groups.some((g) => g !== from && g.toLowerCase() === path.toLowerCase())) problem = "That group already exists.";
    else if (from && inGroup(path, from)) problem = "Choose a destination outside this group.";
  } catch (error) {
    problem = (error as Error).message;
  }
  const submit = () => {
    if (busy || problem) return;
    if (ids.length && (moving || include)) void apply({ kind: "move", ids, group: path }, path);
    else void apply({ kind: "group", from, path }, path);
  };
  return (
    <Modal
      title={title}
      icon={moving || from ? <FolderInput size={17} /> : <FolderPlus size={17} />}
      onClose={close}
      footer={
        <>
          <button className="btn" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !!problem} onClick={submit}>
            {label}
          </button>
        </>
      }
    >
      <form
        className="col skill-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {from && <strong>{groupLabel(from)}</strong>}
        {form.kind !== "rename" && (
          <label className="field">
            {moving ? "Destination" : "Inside"}
            <select
              className="select"
              value={parent}
              onChange={(e) => setParent(e.target.value)}
              data-initial-focus={moving || form.kind === "reparent" ? "" : undefined}
            >
              <option value="">{moving ? "Ungrouped" : "Top level"}</option>
              {groups
                .filter((g) => !from || !inGroup(g, from))
                .map((g) => (
                  <option key={g} value={g}>
                    {groupLabel(g)}
                  </option>
                ))}
            </select>
          </label>
        )}
        {form.kind !== "reparent" && (
          <label className="field">
            {moving ? "New group (optional)" : "Group name"}
            <input
              className="input"
              value={name}
              placeholder="Development/Workflows"
              maxLength={512}
              onChange={(e) => setName(e.target.value)}
              data-initial-focus={!moving ? "" : undefined}
            />
          </label>
        )}
        {form.kind === "new" && ids.length > 0 && (
          <label className="row">
            <input type="checkbox" checked={include} onChange={(e) => setInclude(e.target.checked)} /> Move {skillCount(ids.length)} into this group
          </label>
        )}
        <span className="muted">{form.kind !== "reparent" && "Use / to create subgroups. "}Moving keeps each skill’s on/off settings.</span>
        {problem && (name.trim() || moving) && path !== from && (
          <span className="skill-problem" role="alert">
            {problem}
          </span>
        )}
      </form>
    </Modal>
  );
}

export function RemovedDialog({ removed, installed, busy, close, apply }: Actions & { removed: RemovedSkill[]; installed: Set<string> }) {
  return (
    <Modal title="Removed skills" icon={<ArchiveRestore size={17} />} onClose={close}>
      <div className="col skill-dialog">
        <span className="muted">
          {removed.length ? "Skills return to their previous groups, disabled in every session." : "No removed skills in this profile."}
        </span>
        {removed.map((r) => (
          <div key={r.key} className="row wrap skill-entry">
            <div className="grow">
              <strong>{r.name}</strong>
              <div className="muted">
                {groupLabel(r.group)} · {new Date(r.removedAt).toLocaleString()}
              </div>
            </div>
            {installed.has(r.name) ? (
              <span className="muted">Already installed</span>
            ) : (
              <button
                className="btn sm"
                disabled={busy}
                aria-label={"Restore " + r.name}
                onClick={() => void apply({ kind: "restore", keys: [r.key] }, r.group)}
              >
                Restore
              </button>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

import { useState, type DragEvent } from "react";
import {
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Download,
  Ellipsis,
  Folder,
  FolderInput,
  FolderOpen,
  FolderOutput,
  FolderPlus,
  Inbox,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { PermissionTree } from "@shared/ipc";
import { groupLabel, groupParent, groupTitle, inGroup, type RemovedSkill, type SkillAction } from "@shared/skills";
import type { InventorySkill } from "@shared/types";
import { confirmDialog } from "../../components/dialogs";
import { Menu, Toggle, type MenuItem } from "../../components/primitives";
import { call } from "../../lib/api";
import { toast } from "../../stores/ui";
import { childPath, GroupDialog, RemovedDialog, skillCount, type GroupForm } from "./SkillDialogs";

interface Props {
  profileId: string;
  tree: PermissionTree;
  session: boolean;
  skills: InventorySkill[];
  groups: string[];
  busy: boolean;
  change: (action: SkillAction) => Promise<boolean>;
  open: (name: string) => Promise<void>;
}
type Drag = { group: string } | { ids: string[] };
const idsOf = (skills: InventorySkill[]) => skills.map((s) => s.id);
const toggleIn = (set: Set<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

export function SkillTree({ profileId, tree, session, skills, groups, busy, change, open }: Props) {
  const [query, search] = useState("");
  const [state, filter] = useState("all");
  const [folded, fold] = useState(new Set<string>());
  const [selection, select] = useState(new Set<string>());
  const [form, setForm] = useState<GroupForm>();
  const [removed, setRemoved] = useState<RemovedSkill[]>();
  const [menu, setMenu] = useState<{ anchor: DOMRect; items: MenuItem[] }>();
  const [drag, setDrag] = useState<Drag>();
  const [target, setTarget] = useState<string>();
  const enabled = (s: InventorySkill) => tree.effective.skills[s.id] ?? s.enabledInPi;
  const q = query.trim().toLowerCase();
  const filtering = !!q || state !== "all";
  const shown = skills.filter(
    (s) =>
      (state === "all" || enabled(s) === (state === "on")) &&
      (!q ||
        (q.startsWith("/skill:")
          ? ("/skill:" + s.name).startsWith(q)
          : [s.name, s.description, s.group, groupLabel(s.group!)].some((v) => v?.toLowerCase().includes(q)))),
  );
  const selected = shown.filter((s) => selection.has(s.id));
  const ids = idsOf(selected);
  const clear = () => select(new Set());
  const reset = () => {
    clear();
    search("");
    filter("all");
  };
  const close = () => {
    if (busy) return;
    setForm(undefined);
    setRemoved(undefined);
  };
  const apply = async (action: SkillAction, reveal?: string) => {
    if (!(await change(action))) return;
    close();
    reset();
    if (reveal !== undefined) fold((prev) => new Set([...prev].filter((p) => !inGroup(reveal, p))));
  };
  const activate = async (ids: string[], enable: boolean | null) => {
    if ((await change({ kind: "set", ids, enable })) && filtering) clear();
  };
  const startMove = (entries: InventorySkill[]) => setForm({ kind: "move", parent: entries[0]?.group ?? "", ids: idsOf(entries) });
  const exportZip = async (entries: InventorySkill[]) => {
    if (await call("skills:export", { profileId, ids: idsOf(entries) }, "Could not export skills")) toast("success", "Exported " + skillCount(entries.length));
  };
  const remove = async (entries: InventorySkill[]) => {
    const confirmed = await confirmDialog({
      title: "Remove " + skillCount(entries.length) + "?",
      message:
        "This removes the selected skills from the profile and all its sessions. Restore them later from Removed. Restored skills start disabled.\n\n" +
        entries.map((s) => s.name).join("\n"),
      danger: true,
      confirmLabel: "Remove skills",
    });
    if (confirmed) await apply({ kind: "removeMany", ids: idsOf(entries) });
  };
  const dissolve = async (path: string) => {
    const destination = groupParent(path);
    if (
      await confirmDialog({
        title: "Dissolve group?",
        message:
          groupLabel(path) +
          "\n\n" +
          (destination ? "Skills and subgroups move up to " + groupLabel(destination) + "." : "Skills become ungrouped and subgroups move to the top level.") +
          " All on/off settings stay the same.",
        confirmLabel: "Dissolve group",
        danger: true,
      })
    )
      await apply({ kind: "dissolve", path }, destination);
  };

  function check(entries: InventorySkill[], label: string) {
    const count = entries.filter((s) => selection.has(s.id)).length;
    return (
      <input
        type="checkbox"
        aria-label={label}
        disabled={busy || !entries.length}
        checked={count > 0 && count === entries.length}
        ref={(el) => {
          if (el) el.indeterminate = count > 0 && count < entries.length;
        }}
        onChange={(e) => {
          const next = new Set(selection);
          for (const { id } of entries)
            if (e.target.checked) next.add(id);
            else next.delete(id);
          select(next);
        }}
      />
    );
  }
  function more(label: string, items: MenuItem[]) {
    return (
      <button
        className="icon-btn sm"
        title={"Manage " + label}
        aria-label={"Manage " + label}
        disabled={busy}
        onClick={(e) => setMenu({ anchor: e.currentTarget.getBoundingClientRect(), items })}
      >
        <Ellipsis size={16} />
      </button>
    );
  }
  function skillMenu(s: InventorySkill): MenuItem[] {
    const items: MenuItem[] = [
      { label: session ? "Preview" : "Preview or edit", icon: <Pencil size={14} />, onClick: () => void open(s.name) },
      { label: enabled(s) ? "Disable" : "Enable", onClick: () => void activate([s.id], !enabled(s)) },
    ];
    if (session) items.push({ label: "Use profile default", onClick: () => void activate([s.id], null) });
    else
      items.push(
        { label: "Move to…", icon: <FolderInput size={14} />, onClick: () => startMove([s]) },
        { label: "Export ZIP", icon: <Download size={14} />, onClick: () => void exportZip([s]) },
        { label: "Remove…", danger: true, icon: <Trash2 size={14} />, onClick: () => void remove([s]) },
      );
    return items;
  }
  function groupMenu(path: string, entries: InventorySkill[]): MenuItem[] {
    const items: MenuItem[] = [];
    if (entries.length) {
      const which = filtering ? " matches" : " group";
      items.push(
        { label: "Enable" + which, onClick: () => void activate(idsOf(entries), true) },
        { label: "Disable" + which, onClick: () => void activate(idsOf(entries), false) },
      );
      if (session) items.push({ label: "Use profile defaults", icon: <RotateCcw size={14} />, onClick: () => void activate(idsOf(entries), null) });
      else items.push({ label: "Export " + skillCount(entries.length), icon: <Download size={14} />, onClick: () => void exportZip(entries) });
    }
    if (!session && path && !filtering) {
      if (items.length) items.push({ separator: true, label: "" });
      items.push(
        { label: "New subgroup", icon: <FolderPlus size={14} />, onClick: () => setForm({ kind: "new", parent: path, ids }) },
        { label: "Rename group", icon: <Pencil size={14} />, onClick: () => setForm({ kind: "rename", from: path }) },
        { label: "Move group…", icon: <FolderInput size={14} />, onClick: () => setForm({ kind: "reparent", from: path }) },
        { label: "Dissolve group…", danger: true, icon: <FolderOutput size={14} />, onClick: () => void dissolve(path) },
      );
    }
    return items;
  }

  // Accept only this tree's in-memory drag. External files and text are never interpreted as IDs.
  const endDrag = () => {
    setDrag(undefined);
    setTarget(undefined);
  };
  function draggable(item: Drag) {
    return {
      draggable: !busy && !session && !("group" in item && (!item.group || filtering)),
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("application/x-pico-skill", "move");
        setDrag(item);
      },
      onDragEnd: endDrag,
    };
  }
  function destination(path: string) {
    const allowed = drag && ("group" in drag ? !inGroup(path, drag.group) && path !== groupParent(drag.group) : true);
    return {
      onDragOver: (e: DragEvent) => {
        if (allowed) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          setTarget(path);
        }
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTarget(undefined);
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        endDrag();
        if (!drag || !allowed) return;
        if ("group" in drag) {
          const to = childPath(path, groupTitle(drag.group));
          void apply({ kind: "group", from: drag.group, path: to }, to);
        } else void apply({ kind: "move", ids: drag.ids, group: path }, path);
      },
    };
  }
  function skillRow(s: InventorySkill, depth: number) {
    const chosen = selection.has(s.id);
    return (
      <div
        key={s.id}
        className={"row skill-entry" + (chosen ? " selected" : "")}
        style={{ paddingInlineStart: indent(depth) }}
        {...draggable({ ids: chosen ? ids : [s.id] })}
      >
        {check([s], "Select " + s.name)}
        <button className="skill-link grow" title={s.description || "Preview skill"} disabled={busy} onClick={() => void open(s.name)}>
          <b>/skill:{s.name}</b>
          <span>{s.description}</span>
        </button>
        {session &&
          (tree.override?.skills?.[s.id] !== undefined ? (
            <button
              className="icon-btn sm"
              title="Use profile default"
              aria-label={"Reset " + s.name}
              disabled={busy}
              onClick={() => void activate([s.id], null)}
            >
              <RotateCcw size={14} />
            </button>
          ) : (
            <span className="muted skill-default">Default</span>
          ))}
        <Toggle label={"Use " + s.name} on={enabled(s)} disabled={busy} onChange={(v) => void activate([s.id], v)} />
        {more(s.name, skillMenu(s))}
      </div>
    );
  }

  const children = new Map<string, string[]>();
  for (const path of groups) {
    const parent = groupParent(path);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(path);
  }
  const members = new Map<string, InventorySkill[]>();
  for (const skill of shown) {
    let path = skill.group!;
    do {
      if (!members.has(path)) members.set(path, []);
      members.get(path)!.push(skill);
      path = groupParent(path);
    } while (path);
  }
  const indent = (depth: number) => "calc(12px + " + Math.min(depth, 5) + " * min(3cqi, 17px))";
  function groupRow(path: string, depth: number): React.ReactNode {
    const entries = members.get(path) ?? [];
    if (!entries.length && (filtering || !path || session)) return null;
    const sub = path ? (children.get(path) ?? []) : [];
    const title = groupTitle(path) || "Ungrouped";
    const expanded = filtering || !folded.has(path);
    const count = entries.filter(enabled).length;
    const allOn = count === entries.length;
    const controls = groupMenu(path, entries);
    const label = groupLabel(path);
    return (
      <div key={path} className="skill-branch">
        <div
          className={"row wrap skill-folder" + (target === path ? " drop" : "")}
          data-group={path}
          style={{ paddingInlineStart: indent(depth) }}
          {...draggable({ group: path })}
          {...(drag && "group" in drag && !path ? {} : destination(path))}
        >
          {check(entries, (filtering ? "Select matches in " : "Select all in ") + label)}
          <button
            className="row skill-folder-name grow"
            title={label}
            aria-expanded={expanded}
            disabled={filtering}
            onClick={() => fold(toggleIn(folded, path))}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {!path ? <Inbox size={16} /> : expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
            <strong>{title}</strong>
          </button>
          <div className="row skill-folder-actions">
            <span className="muted">{entries.length ? count + " of " + entries.length + " on" : "Empty"}</span>
            {entries.length > 1 && (
              <button className="btn sm" disabled={busy} onClick={() => void activate(idsOf(entries), !allOn)}>
                {(allOn ? "Disable" : "Enable") + (filtering ? " matches" : " group")}
              </button>
            )}
            {controls.length > 0 && more(label, controls)}
          </div>
        </div>
        {expanded && (
          <>
            {sub.map((g) => groupRow(g, depth + 1))}
            {entries.filter((s) => s.group === path).map((s) => skillRow(s, depth + 1))}
          </>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="row wrap skill-tools">
        <input
          className="input sm grow"
          type="search"
          placeholder="Find skills or groups"
          aria-label="Search skills or groups"
          title="Search names, descriptions and groups. Type /skill: to search commands only."
          value={query}
          onChange={(e) => {
            clear();
            search(e.target.value);
          }}
        />
        <select
          className="select sm"
          aria-label="Skill state"
          value={state}
          onChange={(e) => {
            clear();
            filter(e.target.value);
          }}
        >
          <option value="all">All states</option>
          <option value="on">Enabled</option>
          <option value="off">Disabled</option>
        </select>
        {!session && (
          <>
            <button className="btn sm" disabled={busy} onClick={() => setForm({ kind: "new", parent: "", ids })}>
              <FolderPlus size={15} />
              New group
            </button>
            <button
              className="btn sm"
              disabled={busy}
              onClick={async () => setRemoved(await call("skills:removed", { profileId }, "Could not list removed skills"))}
            >
              <ArchiveRestore size={15} />
              Removed
            </button>
          </>
        )}
      </div>
      <div className="card skill-tree">
        <div className={"row wrap skill-bulk" + (ids.length ? " active" : "")}>
          {ids.length ? (
            <>
              <button className="icon-btn sm" aria-label="Clear selection" onClick={clear}>
                <X size={15} />
              </button>
              <strong className="grow">{ids.length} selected</strong>
              {session ? (
                <button className="btn sm" disabled={busy} onClick={() => void activate(ids, null)}>
                  Use defaults
                </button>
              ) : (
                <button className="btn sm primary" disabled={busy} onClick={() => startMove(selected)}>
                  <FolderInput size={15} />
                  Move to…
                </button>
              )}
              <button className="btn sm" disabled={busy} onClick={() => void activate(ids, true)}>
                Enable
              </button>
              <button className="btn sm" disabled={busy} onClick={() => void activate(ids, false)}>
                Disable
              </button>
              {!session && (
                <>
                  <button className="btn sm ghost" disabled={busy} onClick={() => void exportZip(selected)}>
                    <Download size={15} />
                    Export ZIP
                  </button>
                  <button className="btn sm danger ghost" disabled={busy} onClick={() => void remove(selected)}>
                    <Trash2 size={15} />
                    Remove
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              {check(shown, filtering ? "Select all matches" : "Select all skills")}
              <span className="muted grow">
                {skillCount(shown.length)}
                {filtering ? " found" : ""} · {shown.filter(enabled).length} enabled
              </span>
              <button className="btn sm ghost" disabled={busy || !shown.length} onClick={() => select(new Set(idsOf(shown)))}>
                {filtering ? "Select matches" : "Select all"}
              </button>
            </>
          )}
          {drag && ("group" in drag ? groupParent(drag.group) : !members.has("")) && (
            <div className={"skill-drop-root" + (target === "" ? " drop" : "")} {...destination("")}>
              {"group" in drag ? "Move to top level" : "Move to Ungrouped"}
            </div>
          )}
        </div>
        {groupRow("", 0)}
        {children.get("")?.map((g) => groupRow(g, 0))}
        {!shown.length && (filtering || !groups.length || session) && (
          <div className="row wrap skill-empty muted">
            {filtering ? (
              <>
                <span className="grow">No matching skills.</span>
                <button className="btn sm" onClick={reset}>
                  Clear filters
                </button>
              </>
            ) : session ? (
              "Import a skill to get started."
            ) : (
              "Import a skill or create a group to get started."
            )}
          </div>
        )}
      </div>
      {menu && <Menu {...menu} align="end" onClose={() => setMenu(undefined)} />}
      {form && <GroupDialog {...{ form, groups, busy, apply, close }} />}
      {removed && <RemovedDialog {...{ removed, busy, apply, close }} installed={new Set(tree.inventory.skills.map((s) => s.name))} />}
    </>
  );
}

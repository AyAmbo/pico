import { useState } from "react";
import {
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  FolderSync,
  Code2,
  FlaskConical,
  Layers3,
  Pin,
  Plus,
  MoreHorizontal,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { groupFor, type SessionGroup } from "@shared/collaboration";
import type { SessionSummary } from "@shared/types";
import { changePico, organize, workspaceSettings, useCollaboration, SESSION_MIME, GROUP_MIME } from "../../stores/collaboration";
import { Menu, Modal, useMenu } from "../../components/primitives";
import { StatusIcon, statusLabel } from "../../components/StatusIcon";
import { useUi } from "../../stores/ui";
import { createSession, useSessionAction } from "../../lib/session-setup";
import { WorkspaceFields } from "./SharedWorkspace";
import { GroupFileLinks } from "../files/FileLink";
import { openInFiles } from "../files/Review";
import { FilesView } from "../files/FilesView";
const colors = { orange: "var(--accent-text)", green: "var(--ok)", blue: "var(--info)", violet: "#9b77db", pink: "#ce6084" };
const icons = { folder: Folder, code: Code2, lab: FlaskConical, stack: Layers3 };
export function GroupDialog() {
  const data = useCollaboration((s) => s.data),
    req = useCollaboration((s) => s.organize);
  if (!req || !data) return null;
  const group = data.groups.find((g) => g.id === req.groupId);
  if (req.groupId && !group) return null;
  if (req.view === "files" && group?.workspace)
    return (
      <Modal
        wide
        title={<span className="ellipsis">Shared files · {group.name}</span>}
        icon={<FolderOpen size={18} />}
        className="group-files"
        onClose={() => useCollaboration.setState({ organize: undefined })}
      >
        <GroupFileLinks key={group.id} profileId={data.profileId} groupId={group.id} open={openInFiles}>
          <FilesView group={{ profileId: data.profileId, groupId: group.id }} />
        </GroupFileLinks>
      </Modal>
    );
  return (
    <GroupForm key={req.groupId ?? req.sessionId ?? "create"} groups={data.groups} group={group} sharing={req.view === "workspace"} sessionId={req.sessionId} />
  );
}
function GroupForm({ groups, group, sessionId, sharing }: { groups: SessionGroup[]; group?: SessionGroup; sessionId?: string; sharing: boolean }) {
  const initial = sessionId ? groupFor({ groups }, sessionId)?.id : undefined;
  const [choice, choose] = useState(initial ?? "new");
  const [name, setName] = useState(group?.name ?? "");
  const [workspace, setWorkspace] = useState(group?.workspace);
  const [saving, save] = useState(false);
  const [icon, setIcon] = useState(group?.icon ?? "folder"),
    [color, setColor] = useState(group?.color ?? "orange");
  const close = () => useCollaboration.setState({ organize: undefined });
  const edit = !sessionId || choice === "new";
  const apply = async () => {
    if (sharing && (JSON.stringify(group?.workspace) === JSON.stringify(workspace) || (!group?.workspace && !workspace?.enabled))) {
      close();
      return;
    }
    if (!edit && sessionId) {
      if (await changePico({ kind: "move", sessionId, id: choice || null })) close();
      return;
    }
    const result = group
      ? await changePico({ kind: "group", id: group.id, patch: sharing ? { workspace } : { name, icon, color } })
      : await changePico({ kind: "create", name, icon, color, sessionId, workspace: workspace?.enabled ? workspace : undefined });
    if (result) close();
  };
  const submit = async () => {
    if (saving || (edit && !name.trim())) return;
    save(true);
    try {
      await apply();
    } finally {
      save(false);
    }
  };
  return (
    <Modal
      title={sharing ? <span className="ellipsis">{group?.name}</span> : group ? "Edit group" : sessionId ? "Move to group" : "New group"}
      onClose={() => !saving && close()}
      footer={
        <>
          <button className="btn" disabled={saving} onClick={close}>
            Cancel
          </button>
          <button className="btn primary" disabled={saving || (edit && !name.trim())} onClick={() => void submit()}>
            {saving ? "Applying…" : group ? "Save" : edit ? "Create group" : "Move"}
          </button>
        </>
      }
    >
      <div className="group-form">
        {sessionId && (
          <select className="input" aria-label="Destination" value={choice} onChange={(e) => choose(e.target.value)}>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
            <option value="new">New group…</option>
            {initial && <option value="">Remove from group</option>}
          </select>
        )}
        {edit && !sharing && (
          <>
            <input
              autoFocus
              data-initial-focus
              className="input"
              aria-label="Group name"
              placeholder="Group name"
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (group || !workspace?.enabled)) void submit();
              }}
            />
            <div className="row wrap">
              {Object.entries(icons).map(([k, Icon]) => (
                <button key={k} className={"icon-btn" + (k === icon ? " active" : "")} aria-label={k} aria-pressed={k === icon} onClick={() => setIcon(k)}>
                  <Icon size={17} />
                </button>
              ))}
              <span className="grow" />
              {Object.entries(colors).map(([k, v]) => (
                <button key={k} className="group-color" aria-pressed={color === k} aria-label={k} style={{ background: v }} onClick={() => setColor(k)} />
              ))}
            </div>
          </>
        )}
        {edit && (sharing || !group) && <WorkspaceFields value={workspace} onChange={setWorkspace} members={group?.members ?? []} />}
      </div>
    </Modal>
  );
}
export function GroupRow({
  g,
  members,
  activeId,
  searching,
  children,
}: {
  g: SessionGroup;
  members: SessionSummary[];
  activeId: string | null;
  searching: boolean;
  children: (s: SessionSummary) => React.ReactNode;
}) {
  const action = useSessionAction();
  const menu = useMenu(),
    groups = useCollaboration((s) => s.data?.groups) ?? [];
  const icon = Object.hasOwn(icons, g.icon) ? g.icon : "folder",
    Icon = icons[icon as keyof typeof icons];
  const open = searching || !g.collapsed;
  const status =
    members.find((x) => x.status === "waiting") ??
    members.find((x) => x.status === "error") ??
    members.find((x) => x.status === "running" || x.status === "compacting" || x.status === "starting") ??
    members.find((x) => x.unread);
  const [hover, setHover] = useState(false);
  const browse = () => useCollaboration.setState({ organize: { groupId: g.id, view: "files" } });
  const create = async () => {
    const s = await createSession();
    if (s) {
      await changePico({ kind: "move", id: g.id, sessionId: s.id }, s, true);
      useUi.getState().navigate({ kind: "session", id: s.id });
    }
  };
  const i = groups.indexOf(g);
  return (
    <div
      className={"session-group" + (hover ? " drop" : "")}
      onDragOver={(e) => {
        if ([GROUP_MIME, SESSION_MIME].some((t) => e.dataTransfer.types.includes(t))) {
          e.preventDefault();
          e.stopPropagation();
          setHover(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHover(false);
      }}
      onDrop={(e) => {
        setHover(false);
        const id = e.dataTransfer.getData(SESSION_MIME),
          group = e.dataTransfer.getData(GROUP_MIME);
        if (!id && !group) return;
        e.preventDefault();
        e.stopPropagation();
        if (id)
          void changePico({ kind: "move", sessionId: id, id: g.id, before: (e.target as HTMLElement).closest<HTMLElement>("[data-session]")?.dataset.session });
        else void changePico({ kind: "order", id: group, before: g.id });
      }}
    >
      <div
        className="group-head"
        onContextMenu={(e) => {
          e.preventDefault();
          menu.openPoint(e.clientX, e.clientY);
        }}
      >
        <button
          className="group-label"
          aria-expanded={open}
          draggable
          onDragStart={(e) => e.dataTransfer.setData(GROUP_MIME, g.id)}
          onClick={() => void changePico({ kind: "group", id: g.id, patch: { collapsed: open } })}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          <Icon size={15} color={colors[g.color as keyof typeof colors]} />
          <span className="ellipsis grow" title={g.name}>
            {g.name}
          </span>
          {g.pinned && <Pin size={11} />}{" "}
          {!open && status ? (
            <span className="row sb-count" title={statusLabel(status.status)}>
              <StatusIcon status={status.status} unread={status.unread} />
              {members.filter((s) => s.status === status.status).length}
            </span>
          ) : (
            <span className="sb-count">{members.length}</span>
          )}
        </button>
        {g.workspace?.enabled && (
          <button className="icon-btn sm shared-files-btn" title="Browse shared files" aria-label="Browse shared files" onClick={browse}>
            <FolderSync size={14} />
          </button>
        )}
        <button
          className="icon-btn sm"
          disabled={action.checking}
          title={action.label === "New session" ? "New session in group" : action.label}
          aria-label="New session in group"
          onClick={() => void create()}
        >
          <Plus size={14} />
        </button>
        <button className="icon-btn sm" aria-label="Group actions" onClick={(e) => menu.openAt(e.currentTarget)}>
          <MoreHorizontal size={15} />
        </button>
      </div>
      {menu.anchor && (
        <Menu
          anchor={menu.anchor}
          onClose={menu.close}
          align="end"
          items={[
            { label: "Edit group…", onClick: () => organize(undefined, g.id) },
            { label: "Shared workspace…", icon: <FolderSync size={14} />, onClick: () => workspaceSettings(g.id) },
            ...(g.workspace ? [{ label: "Browse shared files", icon: <FolderOpen size={14} />, onClick: browse }] : []),
            { label: g.pinned ? "Unpin group" : "Pin group", onClick: () => void changePico({ kind: "group", id: g.id, patch: { pinned: !g.pinned } }) },
            {
              label: "Move up",
              icon: <ArrowUp size={14} />,
              disabled: i <= 0,
              onClick: () => void changePico({ kind: "order", id: g.id, before: groups[i - 1]?.id }),
            },
            {
              label: "Move down",
              icon: <ArrowDown size={14} />,
              disabled: i === groups.length - 1,
              onClick: () => void changePico({ kind: "order", id: g.id, before: groups[i + 2]?.id }),
            },
            { label: "Ungroup sessions", onClick: () => void changePico({ kind: "remove", id: g.id }) },
          ]}
        />
      )}
      <div className="group-children">{members.filter((m) => open || m.id === activeId).map(children)}</div>
    </div>
  );
}

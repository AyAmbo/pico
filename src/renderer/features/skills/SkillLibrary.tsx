import { useEffect, useState } from "react";
import { ArrowLeft, FileArchive, FolderOpen, Sparkles, Trash2, Undo2 } from "lucide-react";
import type { PermissionTree, IpcResult } from "@shared/ipc";
import { groupLabel, groupPath, type SkillAction, type SkillReview } from "@shared/skills";
import { toast } from "../../stores/ui";
import { useApp } from "../../stores/app";
import { call, invoke } from "../../lib/api";
import { Modal, Segmented, Spinner } from "../../components/primitives";
import { Markdown } from "../chat/Markdown";
import { SkillTree } from "./SkillTree";
import "./skills.css";

type Editor = { id: string; name: string; original: string; text: string; group: string; originalGroup: string };
const unsaved = new Map<string, Editor>();
function body(text: string) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}

type Undo = { label: string; action: SkillAction };

function undoFor(action: SkillAction, tree: PermissionTree, next: IpcResult<"skills:change">, session: boolean): Undo | undefined {
  if (next.undoGroup) return { label: "Groups updated", action: { kind: "undoGroup", token: next.undoGroup } };
  if (next.removedKeys) return { label: "Skills removed. Undo restores them switched off", action: { kind: "restore", keys: next.removedKeys } };
  if (action.kind === "set") {
    const original = session ? tree.override?.skills : tree.defaults.skills;
    return {
      label: session ? "Session choices updated" : "Profile defaults updated",
      action: { kind: "states", values: Object.fromEntries(action.ids.map((id) => [id, original?.[id] ?? null])) },
    };
  }
  if (action.kind === "edit")
    return {
      label: "Skill updated",
      action: { ...action, original: action.text, text: action.original, originalGroup: groupPath(action.group), group: action.originalGroup ?? "" },
    };
  if (action.kind === "import" || action.kind === "restore") {
    const old = new Set(tree.inventory.skills.map((s) => s.id));
    const ids = next.inventory.skills.filter((s) => s.group !== undefined && !old.has(s.id)).map((s) => s.id);
    if (ids.length === (action.kind === "import" ? action.names.length : action.keys.length))
      return { label: action.kind === "import" ? "Skills imported" : "Skills restored and switched off", action: { kind: "removeMany", ids } };
  }
}

export function SkillLibrary({ sessionId: origin = null, onClose }: { sessionId?: string | null; onClose?: () => void }) {
  const profileId = useApp((s) => s.state?.activeProfile?.id)!;
  const [sessionId, setSession] = useState(origin);
  const live = useApp((s) => s.sessions.some((x) => (!sessionId || sessionId === x.id) && x.driver !== "none"));
  const [view, setView] = useState(0);
  const [undo, setUndo] = useState<Undo>();
  const [restoreGroups, setRestoreGroups] = useState(false);
  const [tree, setTree] = useState<PermissionTree>();
  const [review, setReview] = useState<SkillReview>();
  const [names, setNames] = useState<string[]>([]);
  const [group, setGroup] = useState("");
  const [enable, setEnable] = useState(!!sessionId);
  const draftKey = JSON.stringify([profileId, sessionId]);
  const [editor, setEditor] = useState<Editor | undefined>(() => unsaved.get(draftKey));
  const [mode, setMode] = useState<"Preview" | "Edit">(() => (unsaved.has(draftKey) ? "Edit" : "Preview"));
  const [confirm, setConfirm] = useState<"remove" | "discard">();
  const [busy, setBusy] = useState(false);
  const [restart, setRestart] = useState<"profile" | "session">();
  useEffect(() => {
    let active = true;
    void call("policy:get", { sessionId }).then((tree) => {
      if (active) setTree(tree);
    });
    return () => {
      active = false;
      void invoke("skills:discard", undefined);
    };
  }, [sessionId, profileId]);
  const skills = tree?.inventory.skills.filter((sk) => sk.group !== undefined) ?? [];
  const groups = tree?.inventory.skillGroups ?? [];
  const back = () => {
    if (review) void invoke("skills:discard", undefined);
    setConfirm(undefined);
    setReview(undefined);
    setEditor(undefined);
  };
  const dirty = !!editor && (editor.text !== editor.original || editor.group !== editor.originalGroup);
  useEffect(() => {
    if (editor && dirty) unsaved.set(draftKey, editor);
    else unsaved.delete(draftKey);
  }, [draftKey, editor, dirty]);
  const close = () => {
    if (busy) return;
    if (dirty) setConfirm("discard");
    else if (editor || review) back();
    else onClose?.();
  };
  const change = async (action: SkillAction, undoing = false) => {
    if (!tree || busy) return false;
    setBusy(true);
    try {
      const next = await call("skills:change", { profileId, sessionId, action }, "Could not change skills");
      if (!next) return false;
      setUndo(undoing ? undefined : undoFor(action, tree, next, !!sessionId));
      if (action.kind === "import" || action.kind === "edit" || undoing) setView((n) => n + 1);
      setTree(next);
      if (
        live &&
        (action.kind === "set" ||
          action.kind === "states" ||
          action.kind === "remove" ||
          action.kind === "removeMany" ||
          (action.kind === "edit" && action.text !== action.original) ||
          (action.kind === "import" && action.enable))
      ) {
        const scope = sessionId && (action.kind === "import" || action.kind === "set" || action.kind === "states") ? "session" : "profile";
        setRestart((old) => (old === "profile" ? old : scope));
      }
      back();
      return true;
    } finally {
      setBusy(false);
    }
  };
  const pick = async (folder: boolean) => {
    setBusy(true);
    const r = await call("skills:pick", { profileId, folder }, "Could not open skills");
    setBusy(false);
    if (!r) return;
    setGroup("");
    setEnable(!!sessionId);
    setNames(r.skills.filter((sk) => !tree?.inventory.skills.some((x) => x.name === sk.name)).map((sk) => sk.name));
    setRestoreGroups(r.skills.some((s) => s.group !== undefined));
    setReview(r);
  };
  const open = async (name: string) => {
    const data = await call("skills:read", { profileId, name }, "Could not open skill");
    if (data) {
      setMode("Preview");
      setEditor({ ...data, original: data.text, originalGroup: data.group });
    }
  };
  const grouping = (
    <label className="field">
      Group
      <input
        className="input sm"
        list="pico-skill-groups"
        placeholder="Development/Workflows · Leave blank for Ungrouped"
        maxLength={512}
        value={editor ? editor.group : group}
        onChange={(e) => (editor ? setEditor({ ...editor, group: e.target.value }) : setGroup(e.target.value))}
      />
      <datalist id="pico-skill-groups">
        {groups.filter(Boolean).map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
    </label>
  );
  const scope = sessionId ? "this session" : "this profile";
  const content = (
    <div className="col skill-library">
      {(editor || review) && (
        <div className="row wrap">
          <button className="btn sm" onClick={close}>
            <ArrowLeft size={14} /> Library
          </button>
          <strong className="grow">{editor ? "/skill:" + editor.name : "Review skills"}</strong>
          {editor && !sessionId && (
            <Segmented
              value={mode}
              label="Skill view"
              options={[
                { value: "Preview", label: "Preview" },
                { value: "Edit", label: "Edit" },
              ]}
              onChange={setMode}
            />
          )}
        </div>
      )}
      {review ? (
        <div className="card col">
          <span className="muted">Only import trusted instructions. Pico copies the selected folders and their supporting files into this profile.</span>
          {review.skills.map((s) => {
            const exists = tree?.inventory.skills.some((x) => x.name === s.name);
            return (
              <div key={s.name} className="skill-candidate">
                <label className="row">
                  <input
                    type="checkbox"
                    checked={names.includes(s.name)}
                    disabled={exists}
                    onChange={(e) => setNames(e.target.checked ? [...names, s.name] : names.filter((n) => n !== s.name))}
                  />
                  <b>{s.name}</b>
                  {exists && <small>Already installed</small>}
                </label>
                <span className="muted">{s.description}</span>
                {restoreGroups && <div className="skill-path">{groupLabel(s.group ?? "")}</div>}
                <details>
                  <summary>
                    Preview · {s.files.length} {s.files.length === 1 ? "file" : "files"}
                  </summary>
                  <pre>{s.files.join("\n")}</pre>
                  <Markdown text={body(s.text)} />
                </details>
              </div>
            );
          })}
          {review.skills.some((s) => s.group !== undefined) && (
            <label className="row">
              <input type="checkbox" checked={restoreGroups} onChange={(e) => setRestoreGroups(e.target.checked)} /> Keep groups from ZIP
            </label>
          )}
          {!restoreGroups && grouping}
          <label className="row">
            <input type="checkbox" checked={enable} onChange={(e) => setEnable(e.target.checked)} /> Enable for {scope}
          </label>
          <div className="row wrap">
            <button className="btn sm" onClick={back} disabled={busy}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={!names.length || busy}
              onClick={() => void change({ kind: "import", names, group: restoreGroups ? "" : group, token: review.token, enable, restoreGroups })}
            >
              Import selected ({names.length})
            </button>
          </div>
        </div>
      ) : editor ? (
        <div className="col card">
          {sessionId ? (
            <span className="muted">{groupLabel(editor.group)} · Switch to Profile defaults in the library to edit this skill.</span>
          ) : (
            <>
              <span className="muted">Editing instructions or changing groups affects the profile copy in all sessions. The source stays unchanged.</span>
              {grouping}
            </>
          )}
          {mode === "Preview" ? (
            <section className="skill-text">
              <Markdown text={body(editor.text)} />
            </section>
          ) : (
            <textarea
              className="input mono skill-input"
              spellCheck={false}
              aria-label="SKILL.md"
              value={editor.text}
              onChange={(e) => setEditor({ ...editor, text: e.target.value })}
            />
          )}
          {sessionId ? null : confirm ? (
            <div className="banner warn wrap">
              <span className="grow">
                {confirm === "remove"
                  ? "Remove this skill from all sessions? Pico keeps the copy in the profile’s removed-skills folder."
                  : "Discard unsaved changes?"}
              </span>
              <button className="btn sm" onClick={() => setConfirm(undefined)}>
                Cancel
              </button>
              <button
                className="btn sm danger"
                disabled={busy}
                onClick={() => (confirm === "discard" ? back() : void change({ kind: "remove", id: editor.id, name: editor.name, original: editor.original }))}
              >
                {confirm === "remove" ? "Remove skill" : "Discard"}
              </button>
            </div>
          ) : (
            <div className="row wrap">
              <button className="btn sm" disabled={busy} onClick={() => setConfirm("remove")}>
                <Trash2 size={14} /> Remove
              </button>
              <div className="grow" />
              <button
                className="btn sm primary"
                disabled={!dirty || busy}
                onClick={() =>
                  void change({
                    kind: "edit",
                    id: editor.id,
                    originalGroup: editor.originalGroup,
                    name: editor.name,
                    original: editor.original,
                    text: editor.text,
                    group: editor.group,
                  })
                }
              >
                Save changes
              </button>
            </div>
          )}
        </div>
      ) : !tree ? (
        <Spinner />
      ) : null}
      {tree && (
        <div style={{ display: editor || review ? "none" : "contents" }}>
          <div className="skill-overview col">
            <div className="row wrap">
              {origin ? (
                <Segmented
                  label="Skill scope"
                  value={sessionId ? "session" : "profile"}
                  options={[
                    { value: "profile", label: "Profile defaults" },
                    { value: "session", label: "This session" },
                  ]}
                  onChange={(v) => {
                    if (busy || (v === "session") === !!sessionId) return;
                    setTree(undefined);
                    setUndo(undefined);
                    const next = v === "session" ? origin : null;
                    const draft = unsaved.get(JSON.stringify([profileId, next]));
                    setEditor(draft);
                    setMode(draft ? "Edit" : "Preview");
                    setSession(next);
                  }}
                />
              ) : (
                <strong>Imported skills</strong>
              )}
              <div className="grow" />
              <button className="btn sm primary" disabled={busy} onClick={() => void pick(false)}>
                <FileArchive size={15} /> Import ZIP or SKILL.md
              </button>
              <button className="btn sm" disabled={busy} onClick={() => void pick(true)}>
                <FolderOpen size={15} /> Import folder
              </button>
              {busy && <Spinner />}
            </div>
            <span className="muted">
              {sessionId
                ? "Switches apply to this session. Choose Profile defaults to organize skills."
                : "Organize this profile and choose its defaults. Sessions can override them."}
            </span>
            {!skills.length && (
              <span className="muted">Select a folder or ZIP to include references and scripts. Selecting SKILL.md alone copies only that file.</span>
            )}
          </div>
          {(undo || restart) && (
            <div className="row wrap skill-notice" role="status">
              <span className="grow">
                {undo && undo.label + ". "}
                {restart && "Restart pi to reload skills after the current turn."}
              </span>
              {undo && (
                <button className="btn sm" disabled={busy} onClick={() => void change(undo.action, true)}>
                  <Undo2 size={14} />
                  Undo
                </button>
              )}
              {restart && (
                <button
                  className="btn sm"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      if (restart === "session" && origin) await invoke("session:applyMounts", { sessionId: origin, interrupt: false });
                      else await invoke("sessions:restartRunning", undefined);
                      setRestart(undefined);
                    } catch (error) {
                      toast("error", "Could not reload skills", (error as Error).message);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {restart === "session" ? "Restart pi when idle" : "Restart running sessions when idle"}
                </button>
              )}
            </div>
          )}
          <SkillTree
            key={view}
            profileId={profileId}
            session={!!sessionId}
            tree={tree}
            skills={skills}
            groups={groups}
            busy={busy}
            change={change}
            open={open}
          />
          <span className="muted">
            Use <code>/skill:name</code> in Chat or Terminal. Manage skills supplied by extensions in Permissions → Extensions.
          </span>
        </div>
      )}
    </div>
  );
  return onClose ? (
    <Modal title="Skill library" icon={<Sparkles size={16} />} onClose={close} wide>
      {content}
    </Modal>
  ) : (
    content
  );
}

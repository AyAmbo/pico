import { useEffect, useState } from "react";
import { ArrowLeft, FileArchive, FolderOpen, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import type { PermissionTree } from "@shared/ipc";
import type { SkillAction, SkillReview } from "@shared/skills";
import { useApp } from "../../stores/app";
import { call, invoke } from "../../lib/api";
import { Modal, Segmented, Spinner, Toggle } from "../../components/primitives";
import { Markdown } from "../chat/Markdown";
import "./skills.css";

type Editor = { name: string; original: string; text: string; group: string; originalGroup: string };
const unsaved = new Map<string, Editor>();
function body(text: string) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "");
}

export function SkillLibrary({ sessionId = null, onClose }: { sessionId?: string | null; onClose?: () => void }) {
  const profileId = useApp((s) => s.state?.activeProfile?.id)!;
  const live = useApp((s) => s.sessions.some((x) => (!sessionId || sessionId === x.id) && x.driver !== "none"));
  const [tree, setTree] = useState<PermissionTree>();
  const [review, setReview] = useState<SkillReview>();
  const [names, setNames] = useState<string[]>([]);
  const [group, setGroup] = useState("");
  const [enable, setEnable] = useState(!!sessionId);
  const draftKey = JSON.stringify([profileId, sessionId]);
  const [editor, setEditor] = useState<Editor | undefined>(() => unsaved.get(draftKey));
  const [mode, setMode] = useState<"Preview" | "Edit">(() => (unsaved.has(draftKey) ? "Edit" : "Preview"));
  const [confirm, setConfirm] = useState<"remove" | "discard">();
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const [restart, setRestart] = useState<"profile" | "session">();
  useEffect(() => {
    void call("policy:get", { sessionId }).then(setTree);
    return () => {
      void invoke("skills:discard", undefined);
    };
  }, [sessionId, profileId]);
  const skills = tree?.inventory.skills.filter((sk) => sk.group !== undefined) ?? [];
  const groups = [...new Set(skills.map((sk) => sk.group!))].sort();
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
  const change = async (action: SkillAction) => {
    setBusy(true);
    try {
      const next = await call("skills:change", { profileId, sessionId, action }, "Could not change skills");
      if (!next) return;
      setTree(next);
      if (live && !(action.kind === "edit" && action.text === action.original) && !(action.kind === "import" && !action.enable)) {
        const scope = sessionId && (action.kind === "import" || action.kind === "set") ? "session" : "profile";
        setRestart((old) => (old === "profile" ? old : scope));
      }
      if (action.kind === "import") search("");
      back();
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
        placeholder="Ungrouped or enter a new group"
        maxLength={60}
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
  const filter = query.trim().toLowerCase();
  const filtered = skills.filter((sk) => [sk.name, sk.description, sk.group].some((v) => v?.toLowerCase().includes(filter)));
  const content = (
    <div className="col skill-library">
      {(editor || review) && (
        <div className="row wrap">
          <button className="btn sm" onClick={close}>
            <ArrowLeft size={14} /> Library
          </button>
          <strong className="grow">{editor ? "/skill:" + editor.name : "Review skills"}</strong>
          {editor && (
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
          {grouping}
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
              onClick={() => void change({ kind: "import", names, group, token: review.token, enable })}
            >
              Import selected ({names.length})
            </button>
          </div>
        </div>
      ) : editor ? (
        <div className="col card">
          <span className="muted">Editing instructions or changing groups affects the profile copy in all sessions. The source stays unchanged.</span>
          {grouping}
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
          {confirm ? (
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
                onClick={() => (confirm === "discard" ? back() : void change({ kind: "remove", name: editor.name, original: editor.original }))}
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
                onClick={() => void change({ kind: "edit", name: editor.name, original: editor.original, text: editor.text, group: editor.group })}
              >
                Save changes
              </button>
            </div>
          )}
        </div>
      ) : !tree ? (
        <Spinner />
      ) : (
        <>
          <div className="card col">
            <div>
              <h3>Imported skills</h3>
              <span className="muted">
                Enable skills for {scope}. {sessionId ? "Other sessions keep their own choices." : "Each session can override these defaults in Permissions."}
              </span>
            </div>
            <div className="row wrap">
              <button className="btn sm primary" disabled={busy} onClick={() => void pick(false)}>
                <FileArchive size={15} /> Import ZIP or SKILL.md
              </button>
              <button className="btn sm" disabled={busy} onClick={() => void pick(true)}>
                <FolderOpen size={15} /> Import folder
              </button>
              {busy && <Spinner />}
            </div>
            {!skills.length && (
              <span className="muted">Select a folder or ZIP to include references and scripts. Selecting SKILL.md alone copies only that file.</span>
            )}
          </div>
          {restart && (
            <div className="banner wrap">
              <span className="grow">Restart pi to reload skills. Busy sessions finish their turn first.</span>
              <button
                className="btn sm"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    if (restart === "session" && sessionId) await invoke("session:applyMounts", { sessionId, interrupt: false });
                    else await invoke("sessions:restartRunning", undefined);
                    setRestart(undefined);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {restart === "session" ? "Restart pi when idle" : "Restart running sessions when idle"}
              </button>
            </div>
          )}
          {skills.length > 0 && (
            <input
              className="input sm"
              type="search"
              placeholder="Search skills or groups"
              aria-label="Search skills or groups"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          )}
          {skills.length > 0 && !filtered.length && <span className="muted">No matching skills.</span>}
          {groups.map((g) => {
            const entries = filtered.filter((s) => s.group === g);
            if (!entries.length) return null;
            const enabled = (sk: (typeof entries)[number]) => tree.effective.skills[sk.id] ?? sk.enabledInPi;
            const n = entries.filter(enabled).length;
            const set = (enable: boolean | null, names: string[]) => void change({ kind: "set", enable, names });
            return (
              <section className="card" key={g}>
                <div className="row wrap">
                  <h3 className="grow">{g || "Ungrouped"}</h3>
                  <span className="muted">
                    {n} of {entries.length} on
                  </span>
                  {entries.length > 1 && !filter && (
                    <button
                      className="btn sm"
                      disabled={busy}
                      onClick={() =>
                        set(
                          n !== entries.length,
                          entries.map((s) => s.name),
                        )
                      }
                    >
                      {n === entries.length ? "Disable group" : "Enable group"}
                    </button>
                  )}
                </div>
                {entries.map((s) => (
                  <div key={s.id} className="skill-entry row">
                    <button className="skill-link grow" title="Preview or edit skill" onClick={() => void open(s.name)}>
                      <b>/skill:{s.name}</b>
                      <span>{s.description}</span>
                    </button>
                    {sessionId && tree.override?.skills?.[s.id] !== undefined && (
                      <button
                        className="icon-btn sm"
                        title="Use profile default"
                        aria-label={"Reset " + s.name}
                        disabled={busy}
                        onClick={() => set(null, [s.name])}
                      >
                        <RotateCcw size={14} />
                      </button>
                    )}
                    <Toggle label={"Use " + s.name} on={enabled(s)} disabled={busy} onChange={(v) => set(v, [s.name])} />
                  </div>
                ))}
              </section>
            );
          })}
          <span className="muted">
            Use <code>/skill:name</code> in Chat or Terminal. Manage skills supplied by extensions in Permissions → Extensions.
          </span>
        </>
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

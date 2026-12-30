import { useEffect, useState } from "react";
import { BookOpenText, Copy } from "lucide-react";
import { effectivePico, type PicoSettings } from "@shared/collaboration";
import { Modal, Segmented, Toggle } from "../../components/primitives";
import { confirmDialog } from "../../components/dialogs";
import { changePico, useCollaboration } from "../../stores/collaboration";
import { useChatSession } from "../../stores/chat";
import { call, copyText } from "../../lib/api";
import "./instructions.css";

const keys = ["instructions", "basePrompt", "instructionsPaused", "shareInstructions"] as const;
function fields({ instructions, basePrompt, instructionsPaused, shareInstructions }: PicoSettings) {
  return { instructions, basePrompt, instructionsPaused, shareInstructions };
}
type View = "Edit" | "Preview" | "Last run";
export function Instructions({ sessionId, onClose }: { sessionId: string | null; onClose: () => void }) {
  const profile = useCollaboration((s) => s.data);
  if (!profile) return null;
  const current = sessionId ? effectivePico(profile, sessionId) : profile.defaults;
  return <Editor sessionId={sessionId} initial={current} defaults={profile.defaults} profileId={profile.profileId} onClose={onClose} />;
}
function Editor({
  sessionId,
  initial,
  defaults,
  profileId,
  onClose,
}: {
  sessionId: string | null;
  initial: PicoSettings;
  defaults: PicoSettings;
  profileId: string;
  onClose: () => void;
}) {
  const windowSize = useChatSession(sessionId ?? "")?.live.model?.contextWindow;
  const [draft, setDraft] = useState(() => fields(initial));
  const [view, setView] = useState<View>("Edit");
  const [reset, setReset] = useState(false);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<{ text?: string; last?: string; layers?: string[]; reminder?: string }>();
  const update = (patch: Partial<typeof draft>) => {
    setDraft({ ...draft, ...patch });
    setReset(false);
  };
  const dirty = reset || keys.some((k) => draft[k] !== initial[k]);
  const close = async () => {
    if (
      !saving &&
      (!dirty ||
        (await confirmDialog({
          title: "Discard instruction changes?",
          message: "The next run will keep the saved instructions.",
          confirmLabel: "Discard",
          danger: true,
        })))
    )
      onClose();
  };
  const save = async () => {
    setSaving(true);
    try {
      const result = await changePico({
        kind: "policy",
        sessionId,
        patch: reset ? {} : Object.fromEntries(keys.filter((k) => draft[k] !== initial[k]).map((k) => [k, draft[k]])),
        reset: reset ? [...keys] : [],
      });
      if (result) onClose();
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => {
    if (view === "Edit") return;
    let active = true;
    const values = draft.instructionsPaused ? { basePrompt: "", instructions: "" } : draft;
    setPreview(undefined);
    void (async () => {
      const runtime = sessionId ? await call("session:instructions", { sessionId, draft: values }) : undefined;
      const reminder = runtime?.text ? "" : await call("pico:reminder", { sessionId, profileId });
      if (active) setPreview({ ...runtime, reminder });
    })();
    return () => {
      active = false;
    };
  }, [view, sessionId, draft, profileId]);
  const text =
    view === "Last run"
      ? preview?.last
      : (preview?.text ??
        (draft.instructionsPaused ? preview?.reminder : [draft.basePrompt, preview?.reminder, draft.instructions].filter(Boolean).join("\n\n")));
  const content = view === "Edit" ? draft.basePrompt + draft.instructions : text;
  const tokens = Math.ceil((content?.length ?? 0) / 4);
  return (
    <Modal
      title={sessionId ? "System instructions" : "Default system instructions"}
      wide
      icon={<BookOpenText size={19} />}
      className="instructions"
      onClose={() => void close()}
      footer={
        <>
          <div className="muted grow">{!!content && content.length.toLocaleString() + " characters · ~" + tokens.toLocaleString() + " tokens"}</div>
          <button className="btn" onClick={() => void close()}>
            Cancel
          </button>
          <button className="btn primary" disabled={!dirty || saving} onClick={() => void save()}>
            {sessionId ? "Save for next run" : "Save defaults"}
          </button>
        </>
      }
    >
      <div className="row">
        <Segmented
          label="Instructions view"
          value={view}
          options={(sessionId ? ["Edit", "Preview", "Last run"] : ["Edit", "Preview"]).map((v) => ({ label: v, value: v as View }))}
          onChange={setView}
        />
        {sessionId && view === "Edit" && (
          <button
            className="btn sm"
            onClick={() => {
              setDraft(fields(defaults));
              setReset(true);
            }}
          >
            Use profile defaults
          </button>
        )}
        {view !== "Edit" && text && (
          <button className="btn sm" onClick={() => void copyText(text)}>
            <Copy size={14} /> Copy
          </button>
        )}
      </div>
      {windowSize && tokens > windowSize * 0.1 ? (
        <div className="banner warn">
          Estimated {Math.round((tokens / windowSize) * 100)}% of this model’s context. Leave room for chat history, tools and the reply.
        </div>
      ) : null}
      {view === "Edit" ? (
        <>
          <p className="muted">
            {reset
              ? "Saving restores inheritance from this profile."
              : sessionId
                ? "Changes apply on the next run in chat and terminal. The current run continues."
                : "Sessions inherit these defaults unless they have their own override."}{" "}
            Agent awareness can stay off.
          </p>
          <div className="row">
            <label htmlFor="pico-instructions" className="grow">
              Additional instructions
            </label>
            <span className="muted">{draft.instructionsPaused ? "Paused" : "Enabled"}</span>
            <Toggle label="Enable instructions" on={!draft.instructionsPaused} onChange={(v) => update({ instructionsPaused: !v })} />
          </div>
          <textarea
            data-initial-focus
            id="pico-instructions"
            className="textarea"
            value={draft.instructions}
            placeholder="Describe project conventions, goals or how you prefer the agent to work…"
            onChange={(e) => update({ instructions: e.target.value })}
          />
          <label className="row">
            <input type="checkbox" checked={draft.shareInstructions} onChange={(e) => update({ shareInstructions: e.target.checked })} />
            Include additional instructions in pi-subagents prompts
          </label>
          <details open={initial.basePrompt ? true : undefined}>
            <summary>Advanced · {draft.basePrompt ? "Custom base prompt" : "Use pi’s base prompt"}</summary>
            <p className="muted">
              Replacing the base also replaces pi’s standard tool guidance. Leave empty to inherit. Project context and skills still apply.
            </p>
            <textarea aria-label="Custom base prompt" className="textarea" value={draft.basePrompt} onChange={(e) => update({ basePrompt: e.target.value })} />
          </details>
          <div className="muted">Keep secrets out of instructions. Enabled text is available to this session and its model.</div>
        </>
      ) : !preview ? (
        <div className="muted">Reading prompt…</div>
      ) : (
        <>
          <p className="muted">
            {view === "Last run"
              ? "Captured at the start of the latest run in this pi process, before any provider changes. Kept in memory only."
              : preview.text
                ? "Built from the current pi session and your draft. Extensions can still change this at run time."
                : "Pico additions only. The full preview needs a running pi session."}
          </p>
          {view === "Preview" && preview.layers && (
            <div className="instruction-layers">
              {[...preview.layers, ...(draft.instructions && !draft.instructionsPaused ? ["instructions"] : [])].map((l, i) => (
                <span key={i}>{l}</span>
              ))}
            </div>
          )}
          <pre>{text || (view === "Last run" ? "No run captured since pi started." : "No additions.")}</pre>
        </>
      )}
    </Modal>
  );
}

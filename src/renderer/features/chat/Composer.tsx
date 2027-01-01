import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DraftPanel, PasteReview } from "./DraftPanel";
import { possibleSecret, promptSources } from "@shared/drafts";
import { confirmDialog } from "../../components/dialogs";
import { NotebookText, ArrowUp, AtSign, ImagePlus, ListPlus, Slash, Square, X } from "lucide-react";
import type { ImageContent, PiCommand } from "@shared/types";
import { BRIDGE_COMMAND_PREFIX, BUILTIN_COMMANDS, rankCompletions, TERMINAL_ONLY_EXTENSION_COMMANDS, type CompletionItem } from "@shared/slash";
import { invoke, pathForFile } from "../../lib/api";
import { toast, useUi } from "../../stores/ui";
import { sessionRef } from "@shared/collaboration";
import { SESSION_MIME } from "../../stores/collaboration";
import { useApp } from "../../stores/app";

import { IMAGE_LIMIT, useComposerDraft } from "./composer-draft";

const fileMention = (name: string) => "@" + (/\s/.test(name) ? JSON.stringify(name) : name);

export interface ComposerProps {
  sessionId: string;
  initialDraft?: string;
  busy: boolean;
  disabled: boolean;
  disabledReason?: string;
  editorText: string | null;
  editorMode: "set" | "append";
  onEditorTextConsumed: () => void;
  onSubmit: (text: string, images: ImageContent[], delivery: "steer" | "followUp") => Promise<boolean>;
  onAbort: () => Promise<string[]>;
  /** Something Esc can stop: a run, a `!` command, a compaction */
  interruptible: boolean;
  onDoubleEscape: () => void;
  onCycleModel: () => void;
  onCycleThinking: () => void;
  commandsVersion: number;
}

type Popup = { kind: "slash"; query: string; items: CompletionItem[] } | { kind: "mention"; query: string; start: number; items: string[] } | null;

function readImage(file: File): Promise<ImageContent> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve({ type: "image", mimeType: file.type || "image/png", data: s.slice(s.indexOf(",") + 1) });
    };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function Composer(p: ComposerProps) {
  const { store, text, images, pendingFiles, setText, restore, history: hist } = useComposerDraft(p.sessionId, p.initialDraft);
  const removeImage = (index: number) => store.setState(({ images }) => ({ images: images.filter((_, i) => i !== index) }));
  const overLimit = images.length > IMAGE_LIMIT;
  const [review, showReview] = useState(false);
  const [paste, setPaste] = useState<{ value: string; start: number; end: number }>();
  const delivery = useApp((s) => s.state!.settings.delivery);
  const alternate = delivery === "steer" ? "followUp" : "steer";
  const count = useMemo(() => promptSources(text).length + images.length, [text, images]);
  const [popup, setPopup] = useState<Popup>(null);
  const [sel, setSel] = useState(0);
  const [commands, setCommands] = useState<PiCommand[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const completion = useRef<{ value: string; caret: number } | null>(null);
  // Place the caret when React commits the completion. Waiting until the
  // next frame can overwrite a selection the user has already made.
  useLayoutEffect(() => {
    const pending = completion.current;
    completion.current = null;
    if (pending && ta.current?.value === pending.value) ta.current.setSelectionRange(pending.caret, pending.caret);
  }, [text, popup]);
  // Keyboard selection in the completion popup stays visible.
  useEffect(() => {
    popupRef.current?.querySelector(".popup-item.active")?.scrollIntoView({ block: "nearest" });
  }, [sel, popup]);
  const histIdx = useRef<number>(-1);
  const lastEsc = useRef(0);
  const focusTick = useUi((u) => u.composerFocusTick);
  useEffect(() => {
    ta.current?.focus();
  }, [focusTick, p.sessionId]);

  // pi asked to set the editor text (extension or tree navigation)
  const { editorText, editorMode, onEditorTextConsumed } = p;
  useEffect(() => {
    if (editorText != null) {
      setText((cur) => (editorMode === "append" && cur.trim() ? `${cur.replace(/\s+$/, "")}\n${editorText}` : editorText));
      onEditorTextConsumed();
      ta.current?.focus();
    }
  }, [editorText, editorMode, onEditorTextConsumed]);

  useEffect(() => {
    if (p.disabled) return;
    let active = true;
    void invoke("session:commands", { sessionId: p.sessionId })
      .then((list) => {
        if (active) setCommands(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [p.sessionId, p.disabled, p.commandsVersion]);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [text]);

  const completionItems = useMemo<CompletionItem[]>(() => {
    const builtin: CompletionItem[] = BUILTIN_COMMANDS.map((c) => ({
      name: c.name,
      args: c.args,
      description: c.description,
      source: "builtin",
      handling: c.handling,
    }));
    const fromPi: CompletionItem[] = commands
      .filter((c) => !c.name.startsWith(BRIDGE_COMMAND_PREFIX))
      .map((c) => ({ name: c.name, description: c.description, source: c.source === "skill" ? "skill" : c.source === "prompt" ? "prompt" : "extension" }));
    const names = new Set(fromPi.map((c) => c.name));
    return [...fromPi, ...builtin.filter((b) => !names.has(b.name))];
  }, [commands]);

  const updatePopup = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const slash = /^\/([^\s]*)$/.exec(before);
    if (slash) {
      const items = rankCompletions(completionItems, slash[1] ?? "", 40);
      setPopup(items.length ? { kind: "slash", query: slash[1] ?? "", items } : null);
      setSel(0);
      return;
    }
    const mention = /(^|\s)@([^\s@]*)$/.exec(before);
    if (mention) {
      const query = mention[2] ?? "";
      const start = caret - query.length - 1;
      const refs = useApp
        .getState()
        .sessions.filter((s) => !s.archived && s.id !== p.sessionId && s.title.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 8)
        .map((s) => sessionRef(s));
      setPopup({ kind: "mention", query, start, items: refs });
      void invoke("files:complete", { sessionId: p.sessionId, prefix: query })
        .then((items) =>
          setPopup((cur) => (cur?.kind === "mention" && cur.query === query ? { ...cur, items: query ? [...refs, ...items] : [...items, ...refs] } : cur)),
        )
        .catch(() => undefined);
      setSel(0);
      return;
    }
    setPopup(null);
  };

  const applyCompletion = (value: string, caret: number) => {
    completion.current = { value, caret };
    setText(value);
    setPopup(null);
  };
  const accept = (i: number) => {
    if (!popup) return;
    if (popup.kind === "slash") {
      const item = popup.items[i];
      if (!item) return;
      const command = `/${item.name} `;
      const next = command + (text.startsWith("/") ? text.slice(popup.query.length + 1).replace(/^ /, "") : text);
      applyCompletion(next, command.length);
    } else {
      const item = popup.items[i];
      if (!item) return;
      const caret = ta.current?.selectionStart ?? text.length;
      const isRef = item.startsWith("@[") && item.includes("](pico://session/");
      const inserted = (isRef ? item : fileMention(item)) + (item.endsWith("/") ? "" : " ");
      const next = text.slice(0, popup.start) + inserted + text.slice(caret);
      applyCompletion(next, popup.start + inserted.length);
    }
  };

  const submit = async (delivery: "steer" | "followUp") => {
    const t = text.trim();
    const snapshot = store.getState();
    if ((!t && !images.length) || p.disabled || overLimit || snapshot.pendingFiles || snapshot.text !== text || snapshot.images !== images) return;
    const risky = possibleSecret(t);
    if (
      risky &&
      !(await confirmDialog({
        title: "Send possible credential?",
        message:
          "A local check flagged this draft and may miss other secrets. Sending shares the text with the model and saves it in this conversation. Cancel to edit.",
        confirmLabel: "Send anyway",
        danger: true,
      }))
    )
      return;
    if (store.getState() !== snapshot) return;
    if (!risky && t && hist[hist.length - 1] !== t) {
      hist.push(t);
      if (hist.length > 100) hist.shift();
    }
    histIdx.current = -1;
    store.setState({ text: "", images: [] });
    setPopup(null);
    try {
      if (await p.onSubmit(t, images, delivery)) return;
    } catch (err) {
      toast("error", "Could not send", (err as Error).message);
    }
    // A reply may arrive after the next draft has already been started.
    restore({ text, images });
  };

  const onKeyDown = async (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "F6" && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      setPopup(null);
      e.currentTarget.closest(".session")?.querySelector<HTMLButtonElement>('.s-tabs [aria-current="page"]')?.focus();
      return;
    }
    if ((e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) && (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
    if (popup?.items.length) {
      const n = popup.items.length;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((s) => (s + 1) % n);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (s - 1 + n) % n);
        return;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !e.altKey)) {
        const item = popup.kind === "slash" ? popup.items[sel]?.name : popup.items[sel];
        // Enter on an exact, argument-less slash match submits directly.
        if (e.key === "Enter" && popup.kind === "slash" && item === text.slice(1).trim()) {
          setPopup(null);
        } else {
          e.preventDefault();
          accept(sel);
          return;
        }
      }
    }
    if (e.key === "Escape") {
      if (popup) {
        setPopup(null);
        return;
      }
      e.preventDefault();
      if (p.busy || p.interruptible) {
        await p.onAbort(); // queued text comes back via the editor-append path
        return;
      }
      const now = Date.now();
      if (!text && now - lastEsc.current < 500) p.onDoubleEscape();
      lastEsc.current = now;
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit(e.altKey ? alternate : delivery);
      return;
    }
    if (e.key === "p" && e.ctrlKey && !e.shiftKey) {
      e.preventDefault();
      p.onCycleModel();
      return;
    }
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      p.onCycleThinking();
      return;
    }
    if (e.key === "ArrowUp" && hist.length && (text === "" || histIdx.current >= 0) && !text.includes("\n")) {
      e.preventDefault();
      histIdx.current = histIdx.current < 0 ? hist.length - 1 : Math.max(0, histIdx.current - 1);
      setText(hist[histIdx.current] ?? "");
      return;
    }
    if (e.key === "ArrowDown" && histIdx.current >= 0 && !text.includes("\n")) {
      e.preventDefault();
      histIdx.current += 1;
      if (histIdx.current >= hist.length) {
        histIdx.current = -1;
        setText("");
      } else setText(hist[histIdx.current] ?? "");
    }
  };

  const addFiles = async (files: File[]) => {
    store.setState((s) => ({ pendingFiles: s.pendingFiles + 1 }));
    try {
      const imgs = files.filter((f) => f.type.startsWith("image/"));
      const others = files.filter((f) => !f.type.startsWith("image/"));
      if (imgs.length) {
        const available = () => Math.max(0, IMAGE_LIMIT - store.getState().images.length);
        const results = await Promise.allSettled(imgs.slice(0, available()).map(readImage));
        const loaded = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        const added = loaded.slice(0, available());
        if (added.length) store.setState((cur) => ({ images: [...cur.images, ...added] }));
        const failed = results.length - loaded.length;
        const skipped = imgs.length - added.length - failed;
        if (failed) toast("error", "Could not read " + failed + (failed === 1 ? " image" : " images"));
        if (skipped) toast("warning", "Image limit reached", `Skipped ${skipped} of ${imgs.length}. Attach up to ${IMAGE_LIMIT} images per message.`);
      }
      if (others.length) {
        const paths = others.map((f) => pathForFile(f)).filter(Boolean);
        if (!paths.length) return;
        try {
          const r = await invoke("files:upload", { sessionId: p.sessionId, rootId: "workspace", rel: "", sources: paths });
          // Reference the names actually used (an existing file of the same name is never reused).
          const used = r.names ?? [];
          if (!used.length) return;
          const refs = used.map(fileMention).join(" ");
          setText((t) => (t ? `${t} ${refs} ` : `${refs} `));
          const renamed = used.filter((n, i) => n !== others[i]?.name);
          toast(
            "success",
            `Copied ${used.length} file(s) into the workspace`,
            renamed.length ? `Saved as ${renamed.join(", ")} (the name was taken)` : undefined,
          );
        } catch (err) {
          toast("error", "Upload failed", (err as Error).message);
        }
      }
    } finally {
      store.setState((s) => ({ pendingFiles: s.pendingFiles - 1 }));
    }
  };

  const placeholder = p.disabled
    ? (p.disabledReason ?? "")
    : p.busy
      ? delivery === "steer"
        ? "Steer the agent (Enter) or queue a follow-up (Alt+Enter)…"
        : "Follow up (Enter) or steer the agent (Alt+Enter)…"
      : "Message pi — / commands · @ files or sessions · ! shell";

  return (
    <div
      className={`composer${dragOver ? " drag" : ""}${p.disabled ? " disabled" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files") || e.dataTransfer.types.includes(SESSION_MIME)) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const id = e.dataTransfer.getData(SESSION_MIME);
        if (id) {
          const s = useApp.getState().sessions.find((x) => x.id === id && !x.archived);
          if (s && s.id !== p.sessionId) setText((t) => (t ? t + " " : "") + sessionRef(s) + " ");
          return;
        }
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      {popup && (popup.kind === "slash" ? popup.items.length > 0 : true) && (
        <div className="popup" role="listbox" ref={popupRef}>
          {popup.kind === "slash" ? (
            popup.items.map((it, i) => (
              <button
                key={`${it.source}:${it.name}`}
                role="option"
                aria-selected={i === sel}
                className={`popup-item${i === sel ? " active" : ""}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => (e.preventDefault(), accept(i))}
              >
                <span className="popup-name mono">/{it.name}</span>
                {it.args && <span className="popup-args mono">{it.args}</span>}
                <span className="popup-desc ellipsis">{it.description}</span>
                <span className={`popup-src src-${it.source}`}>
                  {it.source === "builtin"
                    ? it.handling === "terminal"
                      ? "terminal"
                      : "pico"
                    : TERMINAL_ONLY_EXTENSION_COMMANDS.has(it.name)
                      ? "terminal"
                      : it.source}
                </span>
              </button>
            ))
          ) : popup.items.length ? (
            popup.items.map((it, i) => (
              <button
                key={it}
                role="option"
                aria-selected={i === sel}
                className={`popup-item${i === sel ? " active" : ""}`}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => (e.preventDefault(), accept(i))}
              >
                <AtSign size={13} className="muted" />
                <span className="popup-name mono ellipsis">{it.startsWith("@[") ? it.slice(2, it.indexOf("](")) : it}</span>
                {it.startsWith("@[") && <span className="popup-src">session</span>}
              </button>
            ))
          ) : (
            <div className="popup-empty">No matching files or sessions</div>
          )}
        </div>
      )}
      {overLimit && (
        <span role="alert">
          Restored {images.length} images. Remove extras before sending. The limit is {IMAGE_LIMIT} per message.
        </span>
      )}
      {pendingFiles > 0 && (
        <span className="hint" role="status">
          Attaching files…
        </span>
      )}
      {images.length > 0 && (
        <div className="attachments">
          {images.map((img, i) => (
            <div key={i} className="attachment">
              <img src={`data:${img.mimeType};base64,${img.data}`} alt="" />
              <button className="attachment-x" aria-label="Remove image" onClick={() => removeImage(i)}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        rows={1}
        value={text}
        disabled={p.disabled}
        placeholder={placeholder}
        aria-label="Message"
        aria-description="Shift+Tab cycles thinking. F6 focuses the session tabs."
        onChange={(e) => {
          histIdx.current = -1;
          setText(e.target.value);
          updatePopup(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={(e) => void onKeyDown(e)}
        onPaste={(e) => {
          const value = e.clipboardData.getData("text/plain");
          if (value && (value.length > 2000 || possibleSecret(value))) {
            e.preventDefault();
            setPaste({ value, start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd });
            return;
          }
          const files = [...e.clipboardData.files];
          if (files.length) {
            e.preventDefault();
            void addFiles(files);
          }
        }}
        onBlur={() => setPopup(null)}
      />
      {review && <DraftPanel sessionId={p.sessionId} text={text} update={setText} images={images} remove={removeImage} close={() => showReview(false)} />}
      {paste && (
        <PasteReview
          initial={paste.value}
          close={() => setPaste(undefined)}
          insert={(value) => {
            setText((t) => t.slice(0, paste.start) + value + t.slice(paste.end));
            setPaste(undefined);
          }}
        />
      )}
      <div className="composer-bar">
        <button className="btn xs" title="Review attachments and stash drafts" aria-label="Draft and attachments" onClick={() => showReview(true)}>
          <NotebookText size={15} />
          {count || null}
        </button>
        <button
          className="icon-btn sm"
          title="Attach images or files"
          aria-label="Attach"
          disabled={p.disabled}
          onClick={() => document.getElementById(`file-${p.sessionId}`)?.click()}
        >
          <ImagePlus size={16} />
        </button>
        <input
          id={`file-${p.sessionId}`}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <button
          className="icon-btn sm"
          title="Commands"
          aria-label="Commands"
          disabled={p.disabled}
          onClick={() => {
            updatePopup("/", 1);
            ta.current?.focus();
          }}
        >
          <Slash size={15} />
        </button>
        <span className="composer-hint">
          {p.busy ? (
            <>
              <kbd>Enter</kbd> {delivery === "steer" ? "steer" : "follow-up"} · <kbd>Alt+Enter</kbd> {alternate === "steer" ? "steer" : "follow-up"} ·{" "}
              <kbd>Esc</kbd> stop
            </>
          ) : (
            <>
              <kbd>Enter</kbd> send · <kbd>Shift+Enter</kbd> newline
            </>
          )}
        </span>
        <span className="grow" />
        {p.busy && (
          <button className="icon-btn stop-round" title="Stop (Esc)" aria-label="Stop the agent" onClick={() => void p.onAbort()}>
            <Square size={14} />
          </button>
        )}
        {p.busy && (text.trim() || images.length) ? (
          <button
            className="icon-btn send-round"
            title={alternate === "steer" ? "Steer (Alt+Enter)" : "Queue as follow-up (Alt+Enter)"}
            aria-label={alternate === "steer" ? "Steer" : "Queue follow-up"}
            disabled={overLimit || !!pendingFiles}
            onClick={() => void submit(alternate)}
          >
            <ListPlus size={16} />
          </button>
        ) : null}
        <button
          className="icon-btn send-round primary"
          title={p.busy ? (delivery === "steer" ? "Steer (Enter)" : "Follow up (Enter)") : "Send (Enter)"}
          aria-label="Send"
          disabled={p.disabled || !!pendingFiles || overLimit || (!text.trim() && !images.length)}
          onClick={() => void submit(delivery)}
        >
          <ArrowUp size={17} />
        </button>
      </div>
    </div>
  );
}

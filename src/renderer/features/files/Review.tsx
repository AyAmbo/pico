import { useEffect, useRef, useState } from "react";
import { editedText, type FileTarget } from "@shared/review";
import { discardDrafts, fileKey, fileScopeKey, updateDraft, useDraftSession, useFileDrafts } from "./file-drafts";
import { ChatImage, ChatImageScope } from "../chat/ChatImage";
import type { FileRoot } from "@shared/types";
import type { FileScope, IpcResult } from "@shared/ipc";
import { invoke } from "../../lib/api";
import { useChat } from "../../stores/chat";
import { toast, useUi } from "../../stores/ui";
import { confirmDialog } from "../../components/dialogs";
import { Modal } from "../../components/primitives";
import { DocumentSource } from "./FileLink";
import { Markdown } from "../chat/Markdown";
import { chooseView } from "../../lib/session-setup";
import "./review.css";

const targets = new Map<string, FileTarget>();
export function takeTarget(id: string) {
  return targets.get(id);
}
export function clearTarget(id: string) {
  targets.delete(id);
}

export function openInFiles(id: string, target: FileTarget) {
  targets.set(id, target);
  window.dispatchEvent(new Event("pico-open-file"));
  if (!id.startsWith("group:")) useUi.getState().setSessionTab(id, "files");
}
export function FileDialog({ id }: { id: string }) {
  const [target, set] = useState<FileTarget>();
  useEffect(() => {
    function open(e: Event) {
      const { sessionId, target } = (e as CustomEvent<{ sessionId: string; target: FileTarget }>).detail;
      if (id !== sessionId) return;
      if (target.kind === "dir") {
        set(undefined);
        openInFiles(id, target);
      } else set(target);
    }
    window.addEventListener("pico-file", open);
    return () => window.removeEventListener("pico-file", open);
  }, [id]);
  if (!target) return null;
  return (
    <Modal
      title={target.rel.split("/").pop() || target.root.label}
      wide
      onClose={() => set(undefined)}
      footer={
        <button
          className="btn"
          onClick={() => {
            set(undefined);
            openInFiles(id, target);
          }}
        >
          Open in Files
        </button>
      }
    >
      <div className="review-modal">
        <Reader source={{ sessionId: id }} {...target} key={JSON.stringify([target.root.id, target.rel, target.line])} close={() => set(undefined)} />
      </div>
    </Modal>
  );
}

function quote(id: string, source: string, excerpt: string) {
  useChat.getState().appendToEditor(id, "> [" + source + "]\n> " + excerpt.replaceAll("\n", "\n> ") + "\n\n");
  chooseView(id, "chat");
  useUi.getState().focusComposer();
  window.getSelection()?.removeAllRanges();
}
export function SelectionQuote({ id }: { id: string }) {
  const [selection, set] = useState<{ x: number; y: number; text: string; source: string }>();
  useEffect(() => {
    const change = () => {
      const s = window.getSelection(),
        node = s?.anchorNode?.parentElement?.closest(".chat .assistant, .chat .user-bash");
      if (!node || !s?.rangeCount || s.isCollapsed || !node.contains(s.focusNode) || !s.toString().trim()) return set(undefined);
      const rect = s.getRangeAt(0).getBoundingClientRect();
      set({
        x: Math.min(innerWidth - 165, Math.max(4, rect.left)),
        y: rect.top > 46 ? rect.top - 40 : rect.bottom + 5,
        text: s.toString(),
        source: s.anchorNode?.parentElement?.closest(".tool-card, .user-bash") ? "Tool output" : "Assistant",
      });
    };
    document.addEventListener("selectionchange", change);
    return () => document.removeEventListener("selectionchange", change);
  }, []);
  if (!selection) return null;
  return (
    <button
      style={{ position: "fixed", zIndex: 25, top: selection.y, left: selection.x }}
      className="btn sm primary"
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        quote(id, selection.source, selection.text);
        set(undefined);
      }}
    >
      Quote to draft
    </button>
  );
}

export function Reader({
  source,
  root,
  rel,
  line = 1,
  close,
  editable = false,
  refresh = 0,
  onSaved,
}: {
  source: FileScope;
  root: FileRoot;
  rel: string;
  line?: number;
  close: () => void;
  editable?: boolean;
  refresh?: number;
  onSaved?: () => void;
}) {
  const [data, set] = useState<IpcResult<"files:read">>();
  const id = fileScopeKey(source);
  const canQuote = "sessionId" in source;
  const session = useDraftSession(id);
  const writable = editable && root.mode === "rw" && !root.file;
  const draft = useFileDrafts((m) => (writable ? m.get(fileKey(session, root, rel)) : undefined));
  const [error, fail] = useState(""),
    [editing, setEditing] = useState(false),
    [saving, save] = useState(false);
  const [query, search] = useState(""),
    [render, preview] = useState(false);
  const [current, go] = useState(line),
    [revision, reload] = useState(0);
  const [selection, select] = useState<{ text: string; from: string; to: string }>();
  const box = useRef<HTMLDivElement>(null);
  const edit = draft?.text ?? (editing && writable && !data?.truncated ? data?.text : null);
  const name = root.agentPath + (rel ? "/" + rel : "");
  useEffect(() => {
    let active = true;
    const req = { ...source, rootId: root.id, rel };
    void invoke("files:read", req).then(
      (res) => {
        if (active) {
          set(res);
          fail("");
        }
      },
      () => {
        if (active) {
          set(undefined);
          fail("This file is no longer available. Check Files or review folder access.");
        }
      },
    );
    const timer = setInterval(
      () =>
        void invoke("files:roots", source)
          .then((rs) => {
            if (active && !rs.some((r) => r.id === root.id && r.hostPath === root.hostPath && r.mode === root.mode)) close();
          })
          .catch(() => {
            if (active) close();
          }),
      3000,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id, root.id, root.mode, root.hostPath, rel, revision, refresh]);
  const lines = (edit == null ? (data?.text ?? "") : "").split("\n"),
    first = Math.floor((current - 1) / 400) * 400;
  const hits = query ? lines.flatMap((l, i) => (l.toLowerCase().includes(query.toLowerCase()) ? [i + 1] : [])) : [];
  const inEditor = edit != null;
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const input = editor.current;
    if (!inEditor || !input) return;
    const pos = input.value
      .split("\n")
      .slice(0, Math.max(0, current - 1))
      .reduce((n, s) => n + s.length + 1, 0);
    input.focus();
    input.setSelectionRange(pos, pos);
    input.scrollTop = Math.max(0, (current - 1) * parseFloat(getComputedStyle(input).lineHeight) - input.clientHeight / 3);
  }, [inEditor, current]);
  const canSave = !!draft && !saving && data?.text === draft.original && !data.truncated;
  useEffect(() => {
    select(undefined);
    const el = box.current;
    const row = el?.querySelector<HTMLElement>("[data-line='" + current + "']");
    if (!el || !row) return;
    const reveal = () => {
      el.scrollTop = row.offsetTop - el.clientHeight / 3;
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(el);
    return () => observer.disconnect();
  }, [current, data, render, inEditor]);
  useEffect(() => {
    const clear = () => {
      const s = window.getSelection();
      if (!s || s.isCollapsed || !box.current?.contains(s.anchorNode) || !box.current.contains(s.focusNode)) select(undefined);
    };
    document.addEventListener("selectionchange", clear);
    return () => document.removeEventListener("selectionchange", clear);
  }, []);
  async function commit() {
    if (!draft) return;
    save(true);
    try {
      await invoke("files:edit", { ...source, rootId: root.id, rel, previous: draft.original, text: draft.text });
      discardDrafts([draft]);
      setEditing(false);
      reload((n) => n + 1);
      onSaved?.();
      toast("success", "Saved file");
    } catch (e) {
      fail((e as Error).message + " Your changes are still in the editor.");
    } finally {
      save(false);
    }
  }
  return (
    <div className="reader">
      <div className="row wrap">
        <span className="mono ellipsis grow" title={name}>
          {name}
        </span>
        {draft ? (
          <span className="muted">Unsaved · kept until quit</span>
        ) : !writable || data?.truncated ? (
          <span className="muted">{root.mode === "ro" ? "Read-only access" : "Preview only"}</span>
        ) : (
          data?.text != null &&
          edit == null && (
            <button className="btn xs" onClick={() => setEditing(true)}>
              Edit file
            </button>
          )
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {draft && data && data.text !== draft.original && !error && <div role="alert">File changed on disk. Copy your edits before reloading.</div>}
      {!inEditor &&
        (data?.image ? (
          <div className="file-image">
            <ChatImageScope sessionId={id}>
              <ChatImage reload={() => reload((n) => n + 1)} src={data.image} alt={rel.split("/").pop() || root.label} />
            </ChatImageScope>
          </div>
        ) : data?.binary ? (
          <div>Preview unavailable. Use Save as in Files to download.</div>
        ) : (
          data?.truncated && <div>Preview limited to 512 KiB.</div>
        ))}
      {edit != null ? (
        <>
          <textarea
            aria-label="File content"
            ref={editor}
            className="textarea mono grow"
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                if (canSave) void commit();
              }
            }}
            spellCheck={false}
            value={edit.replace(/\r\n?/g, "\n")}
            readOnly={saving}
            onChange={(e) => {
              setEditing(true);
              updateDraft({ session, root, rel, original: draft?.original ?? data!.text!, text: editedText(edit, e.target.value) });
            }}
          />
          <div className="row wrap">
            <button className="btn sm primary" disabled={!canSave} onClick={() => void commit()}>
              Save file
            </button>
            <button
              className="btn sm"
              disabled={saving}
              onClick={async () => {
                if (
                  draft &&
                  !(await confirmDialog({
                    title: "Discard unsaved edits?",
                    message: "Reload the current file from disk and lose your changes.",
                    confirmLabel: "Discard edits",
                    danger: true,
                  }))
                )
                  return;
                if (draft) discardDrafts([draft]);
                setEditing(false);
                reload((n) => n + 1);
              }}
            >
              Discard and reload
            </button>
          </div>
        </>
      ) : (
        data?.text != null && (
          <>
            <div className="row wrap">
              {!render && (
                <>
                  <input
                    onFocus={() => select(undefined)}
                    aria-label="Search file"
                    className="input grow"
                    style={{ width: 110 }}
                    placeholder="Find in file"
                    value={query}
                    onChange={(e) => {
                      const q = e.target.value;
                      select(undefined);
                      search(q);
                      if (q) go(Math.max(1, 1 + lines.findIndex((l) => l.toLowerCase().includes(q.toLowerCase()))));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") go(hits.find((n) => n > current) ?? hits[0] ?? current);
                    }}
                  />
                  {query && (
                    <button className="btn xs" disabled={!hits.length} onClick={() => go(hits.find((n) => n > current) ?? hits[0] ?? current)}>
                      {hits.length} matches ↓
                    </button>
                  )}
                </>
              )}
              {/\.md(x|own)?$|\.markdown$/i.test(name) && (
                <button className="btn xs" onClick={() => preview(!render)}>
                  {render ? "Source" : "Markdown preview"}
                </button>
              )}
              {canQuote && selection && !render && (
                <button
                  className="btn xs"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    quote(id, name + ":" + selection.from + "-" + selection.to, selection.text);
                    close();
                  }}
                >
                  Quote to draft
                </button>
              )}
            </div>
            {render ? (
              <div style={{ overflow: "auto" }}>
                <DocumentSource.Provider value={{ root, rel }}>
                  <Markdown text={data.text} />
                </DocumentSource.Provider>
              </div>
            ) : (
              <>
                {lines.length > 400 && (
                  <div className="row">
                    <button className="btn xs" disabled={!first} onClick={() => go(first - 399)}>
                      Previous
                    </button>
                    {first + 1}–{Math.min(first + 400, lines.length)} of {lines.length}
                    <button className="btn xs" disabled={first + 400 >= lines.length} onClick={() => go(first + 401)}>
                      Next
                    </button>
                  </div>
                )}
                {current > lines.length && (
                  <button className="btn xs" onClick={() => go(1)}>
                    Line unavailable · Go to start
                  </button>
                )}
                <div
                  className="source-lines"
                  ref={box}
                  tabIndex={0}
                  aria-label="File source"
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                      e.preventDefault();
                      go(Math.max(1, Math.min(lines.length, current + (e.key === "ArrowDown" ? 1 : -1))));
                    }
                    if (canQuote && e.key === "Enter" && (e.ctrlKey || e.metaKey) && lines[current - 1]) {
                      e.preventDefault();
                      quote(id, name + ":" + current, lines[current - 1]!);
                      close();
                    }
                  }}
                  title={canQuote ? "Up or Down selects a line. Ctrl+Enter quotes it." : "Up or Down selects a line."}
                  onMouseUp={() => {
                    const s = window.getSelection();
                    if (!s?.rangeCount || s.isCollapsed) return select(undefined);
                    const r = s.getRangeAt(0);
                    const n = (x: Node) => x.parentElement?.closest<HTMLElement>("[data-line]")?.dataset.line;
                    const from = n(r.startContainer),
                      to = n(r.endContainer);
                    select(from && to ? { from, to, text: s.toString() } : undefined);
                  }}
                >
                  {lines.slice(first, first + 400).map((text, i) => (
                    <div
                      key={first + i}
                      data-line={first + i + 1}
                      className={first + i + 1 === current ? "current" : hits.includes(first + i + 1) ? "match" : ""}
                    >
                      {text || "\n"}
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )
      )}
    </div>
  );
}

export function Checkout({ source, rootId, tick }: { source: FileScope; rootId: string; tick: number }) {
  const [data, set] = useState<IpcResult<"files:checkout">>();
  useEffect(() => {
    let active = true;
    void invoke("files:checkout", { ...source, rootId })
      .then((res) => {
        if (active) set(res);
      })
      .catch(() => {
        if (active) set(undefined);
      });
    return () => {
      active = false;
    };
  }, [source, rootId, tick]);
  const git = data?.git;
  return (
    <>
      {!!data?.writers.length && <div className="checkout-warning">Also writable by {data.writers.join(", ")}</div>}
      {git && (
        <details className="checkout">
          <summary>
            {git.branch} · {git.changed.length} {git.changed.length === 1 ? "difference" : "differences"} from index {git.partial ? "(partial)" : ""}
          </summary>
          <p>Compared {git.checked} tracked files by content. Excludes staged and untracked changes.</p>
          {git.changed.map((name) => (
            <div key={name}>{name}</div>
          ))}
        </details>
      )}
    </>
  );
}

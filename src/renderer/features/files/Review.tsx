import { useEffect, useRef, useState, type ReactNode } from "react";
import { fileReference, resolveReference } from "@shared/review";
import type { FileRoot } from "@shared/types";
import type { IpcResult } from "@shared/ipc";
import { invoke } from "../../lib/api";
import { useChat } from "../../stores/chat";
import { toast, useUi } from "../../stores/ui";
import { Modal } from "../../components/primitives";
import { Markdown } from "../chat/Markdown";
import { chooseView } from "../../lib/session-setup";
import "./review.css";

type Location = { root: FileRoot; rel: string; line: number };
const targets = new Map<string, Location>();
export function takeTarget(id: string) {
  return targets.get(id);
}
export function clearTarget(id: string) {
  targets.delete(id);
}

export function FileLink({ path, children }: { path: string; children?: ReactNode }) {
  const ref = fileReference(path);
  const session = useUi((s) => s.route.kind === "session");
  return session && ref ? (
    <button className="file-ref" title={path} onClick={() => window.dispatchEvent(new CustomEvent("pico-file", { detail: ref }))}>
      {children ?? path}
    </button>
  ) : (
    <>{children ?? path}</>
  );
}
export function FileDialog({ id }: { id: string }) {
  const [target, set] = useState<Location>();
  useEffect(() => {
    let seq = 0;
    function open(e: Event) {
      const { path, line } = (e as CustomEvent<{ path: string; line: number }>).detail;
      const n = ++seq;
      void invoke("files:roots", { sessionId: id })
        .then((roots) => {
          if (n !== seq) return;
          const t = resolveReference(roots, path);
          if (t) set({ ...t, line });
          else toast("warning", "Path unavailable", "Only the current workspace and approved folders can be opened.");
        })
        .catch(() => toast("error", "Could not check folder access"));
    }
    window.addEventListener("pico-file", open);
    return () => {
      seq++;
      window.removeEventListener("pico-file", open);
    };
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
            targets.set(id, target);
            window.dispatchEvent(new Event("pico-open-file"));
            set(undefined);
            useUi.getState().setSessionTab(id, "files");
          }}
        >
          Open in Files
        </button>
      }
    >
      <div className="review-modal">
        <Reader id={id} {...target} key={target.root.id + target.rel} close={() => set(undefined)} />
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
  id,
  root,
  rel,
  line = 1,
  close,
  editable = false,
}: {
  id: string;
  root: FileRoot;
  rel: string;
  line?: number;
  close: () => void;
  editable?: boolean;
}) {
  const [data, set] = useState<IpcResult<"files:read">>();
  const [error, fail] = useState(""),
    [edit, write] = useState<string>(),
    [saving, save] = useState(false);
  const [query, search] = useState(""),
    [render, preview] = useState(false);
  const [current, go] = useState(line),
    [revision, reload] = useState(0);
  const [selection, select] = useState<{ text: string; from: string; to: string }>();
  const box = useRef<HTMLDivElement>(null);
  const name = root.agentPath + (rel ? "/" + rel : "");
  useEffect(() => {
    let active = true;
    const req = { sessionId: id, rootId: root.id, rel };
    void invoke("files:read", req).then(
      (res) => {
        if (active) {
          set(res);
          fail("");
        }
      },
      (e) => {
        if (active) {
          set(undefined);
          fail(e.message);
        }
      },
    );
    const timer = setInterval(
      () =>
        void invoke("files:roots", { sessionId: id })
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
  }, [id, root.id, root.mode, root.hostPath, rel, revision]);
  const lines = (data?.text ?? "").split("\n"),
    first = Math.floor((current - 1) / 400) * 400;
  const hits = query ? lines.flatMap((l, i) => (l.toLowerCase().includes(query.toLowerCase()) ? [i + 1] : [])) : [];
  useEffect(() => {
    const row = box.current?.querySelector<HTMLElement>("[data-line='" + current + "']");
    if (row && box.current) box.current.scrollTop = row.offsetTop - box.current.clientHeight / 3;
  }, [current, data, render, edit !== undefined]);
  async function commit() {
    if (edit == null || data?.text == null) return;
    save(true);
    try {
      const text = data.text.includes("\r\n") ? edit.replace(/\r?\n/g, "\r\n") : edit;
      await invoke("files:edit", { sessionId: id, rootId: root.id, rel, previous: data.text, text });
      write(undefined);
      reload((n) => n + 1);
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
        {!editable || root.mode !== "rw" || root.file || data?.truncated ? (
          <span className="muted">{root.mode === "ro" ? "Read-only access" : "Preview only"}</span>
        ) : (
          data?.text != null &&
          edit == null && (
            <button className="btn xs" onClick={() => write(data.text!)}>
              Edit file
            </button>
          )
        )}
      </div>
      {error && <div role="alert">{error}</div>}
      {data?.binary && <div>Binary file · Use Save as to download.</div>}
      {data?.truncated && <div>Preview limited to 512 KiB.</div>}
      {data?.text != null &&
        (edit != null ? (
          <>
            <textarea aria-label="File content" className="input mono grow" spellCheck={false} value={edit} onChange={(e) => write(e.target.value)} />
            <div className="row">
              <button
                className="btn sm"
                disabled={saving}
                onClick={() => {
                  write(undefined);
                  reload((n) => n + 1);
                }}
              >
                Discard and reload
              </button>
              <button className="btn sm primary" disabled={saving || edit === data.text} onClick={() => void commit()}>
                Save file
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="row wrap">
              {!render && (
                <>
                  <input
                    aria-label="Search file"
                    className="input grow"
                    style={{ width: 110 }}
                    placeholder="Find in file"
                    value={query}
                    onChange={(e) => {
                      const q = e.target.value;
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
              {selection && !render && (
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
                <Markdown text={data.text} />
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
        ))}
    </div>
  );
}

export function Checkout({ id, rootId, tick }: { id: string; rootId: string; tick: number }) {
  const [data, set] = useState<IpcResult<"files:checkout">>();
  useEffect(() => {
    let active = true;
    void invoke("files:checkout", { sessionId: id, rootId })
      .then((res) => {
        if (active) set(res);
      })
      .catch(() => {
        if (active) set(undefined);
      });
    return () => {
      active = false;
    };
  }, [id, rootId, tick]);
  const git = data?.git;
  return (
    <>
      {!!data?.writers.length && <div className="checkout-warning">Also writable by {data.writers.join(", ")}</div>}
      {git && (
        <details className="checkout">
          <summary>
            {git.branch} · {git.changed.length} differences from index {git.partial ? "(partial)" : ""}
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

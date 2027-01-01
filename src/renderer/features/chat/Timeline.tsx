import { reportedEdits } from "@shared/review";
import { FileLink } from "../files/FileLink";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ChevronDown, ChevronRight, ChevronUp, List } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import { activePath, buildIndex, buildRenderItems, type RenderItem } from "@shared/chat-model";
import { elapsed, foldTurns, PAGE_TURNS, promptIndex, turnStartKey, type ChatDisplay, type PromptMark, type TurnBreaks } from "@shared/turns";
import type { AssistantMetric, SessionEntry } from "@shared/types";
import { Modal } from "../../components/primitives";
import { useApp } from "../../stores/app";
import "./timeline.css";

const displays = [
  { value: "compact", label: "Compact", description: "Fold earlier steps as the agent works." },
  { value: "standard", label: "Standard", description: "Show live steps, then fold them when the turn ends." },
  { value: "detailed", label: "Detailed", description: "Keep every step visible. Open a tool to see its output." },
] as const;

type Anchor = { key: string; offset: number };
type View = { first?: string; anchor?: Anchor; expanded: Set<string>; details: Map<string, number> };
// Retain only entry IDs and offsets between tab switches, never transcript data.
const views = new Map<string, View>();
function remember(id: string) {
  const view = views.get(id) ?? { expanded: new Set<string>(), details: new Map<string, number>() };
  views.delete(id);
  views.set(id, view);
  if (views.size > 50) views.delete(views.keys().next().value!);
  return view;
}
export function useHistoryWindow(id: string, entries: SessionEntry[] | undefined, leaf: string | null | undefined) {
  const view = useMemo(() => remember(id), [id]);
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const { first } = view;
  const disclosures = useMemo(
    () => ({
      positions: view.details,
      setOpen(key: string, open: boolean, children?: string[]) {
        const next = new Set(view.expanded);
        if (open) next.add(key);
        else next.delete(key);
        if (children) {
          // A manual collapse wins over automatic expansion, but reopening
          // the group should restore its children and their scroll positions.
          if (!open) for (const child of children) next.delete(child);
        } else if (open) view.details.set(key, 0);
        else view.details.delete(key);
        view.expanded = next;
        refresh();
      },
    }),
    [view],
  );
  const { index, path, prompts, start } = useMemo(() => {
    const index = buildIndex(entries ?? []);
    const path = activePath(index, leaf, entries ?? []);
    return { index, path, ...promptIndex(path) };
  }, [entries, leaf]);
  const saved = useMemo(() => (first ? path.findIndex((e) => e.id === first) : -1), [first, path]);
  const startAt = saved < 0 ? start : Math.min(start, saved);
  const items = useMemo(() => buildRenderItems(index, path.slice(startAt)), [index, path, startAt]);
  const load = useCallback(
    (pos: number) => {
      view.first = path[pos]?.id;
      refresh();
    },
    [path, view],
  );
  return { items, path, prompts, view, startAt, load, disclosures };
}

function PromptList({ prompts, go, close }: { prompts: PromptMark[]; go: (p: PromptMark) => void; close: () => void }) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const match = query.trim().toLowerCase();
  const found = prompts.filter((p) => !match || p.text.toLowerCase().includes(match)).reverse();
  function snippet(p: PromptMark) {
    if (!match || p.label.toLowerCase().includes(match)) return p.label;
    const start = Math.max(0, p.text.toLowerCase().indexOf(match) - 70);
    return (start ? "…" : "") + p.text.slice(start, start + 320);
  }
  return (
    <Modal title="Jump to prompt" onClose={close}>
      <input
        className="input prompt-search"
        placeholder="Search your prompts…"
        data-initial-focus
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && found[0]) go(found[0]);
        }}
      />
      <div className="prompt-list">
        {found.length === 0 && <p className="muted">No matching prompts.</p>}
        {found.slice(0, limit).map((p) => (
          <button key={p.key} onClick={() => go(p)}>
            {snippet(p)}
          </button>
        ))}
        {found.length > limit && (
          <button className="muted" onClick={() => setLimit((n) => n + 100)}>
            Show more prompts
          </button>
        )}
      </div>
    </Modal>
  );
}

function nodeInView(el: HTMLElement) {
  // Ignore a sliver of the preceding answer after a prompt jump.
  const top = el.getBoundingClientRect().top + 16;
  return [...el.querySelectorAll<HTMLElement>("[data-row]")].find((node) => node.getBoundingClientRect().bottom > top);
}
export function Timeline({
  history,
  metrics,
  breaks,
  busy,
  stick,
  render,
  children,
}: {
  history: ReturnType<typeof useHistoryWindow>;
  metrics: Map<number, AssistantMetric>;
  breaks?: TurnBreaks;
  busy: boolean;
  stick: RefObject<boolean>;
  render: (item: RenderItem) => ReactNode;
  children: ReactNode;
}) {
  const { items, prompts, view, startAt, load } = history;
  const mode = useApp((s) => s.state?.settings.chatDisplay ?? "standard");
  const { expanded } = view;
  const [picker, setPicker] = useState(false);
  const [atBottom, setAtBottom] = useState(!view.anchor);
  const [current, setCurrent] = useState(Math.max(0, prompts.length - 1));
  const scroll = useRef<HTMLDivElement>(null);
  const viewportHeight = useRef(0);
  const reading = useRef<Anchor | null>(null);
  const release = () => {
    reading.current = null;
  };
  const restore = useCallback(() => {
    const el = scroll.current;
    if (!el) return;
    viewportHeight.current = el.clientHeight;
    if (stick.current) {
      reading.current = null;
      el.scrollTop = el.scrollHeight;
    } else if (reading.current) {
      const { key, offset } = reading.current;
      const thought = el.querySelector<HTMLElement>('[data-thought="' + CSS.escape(key) + '"]');
      if (thought) el.scrollTop += thought.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
    }
  }, [stick]);
  const [target, setTarget] = useState<Anchor | undefined>(view.anchor);
  const rows = useMemo(() => foldTurns(items, mode, busy, expanded, metrics, breaks), [items, mode, busy, expanded, metrics, breaks]);
  const virtual = rows.length > 60;
  const keyOf = useCallback((i: number) => rows[i]!.key, [rows]);
  const list = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => scroll.current,
    getItemKey: keyOf,
    estimateSize: (i) => (rows[i]?.kind === "fold" ? 42 : 116),
    overscan: 6,
    paddingStart: startAt ? 52 : 0,
  });
  const height = list.getTotalSize();
  const offsets = useMemo(() => new Map(rows.map((r, i) => [r.key, i])), [rows]);
  const track = useCallback(() => {
    const el = scroll.current;
    if (!el || target) return;
    // Zoom and resizing can emit a scroll before ResizeObserver restores the
    // live tail. Don't treat this as the reader scrolling away from it.
    if (stick.current && el.clientHeight !== viewportHeight.current) return;
    const near = !reading.current && el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    stick.current = near;
    setAtBottom(near);
    const node = near ? null : nodeInView(el);
    const key = node?.dataset.row;
    view.anchor = node && key ? { key, offset: node.getBoundingClientRect().top - el.getBoundingClientRect().top } : undefined;
    const row = key ? offsets.get(key) : undefined;
    setCurrent(
      row == null
        ? prompts.length - 1
        : Math.max(
            0,
            prompts.findLastIndex((p) => (offsets.get(p.key) ?? -1) <= row),
          ),
    );
  }, [prompts, offsets, target, view, stick]);

  // Anchor by entry, so prepending a page or measuring a tall result keeps the
  // same text under the reader. A distant prompt can be outside the mounted rows.
  useLayoutEffect(() => {
    const el = scroll.current;
    if (!el) return;
    if (target) {
      release();
      const i = offsets.get(target.key);
      if (i == null) {
        const key = turnStartKey(items, target.key);
        setTarget(key && offsets.has(key) ? { key, offset: 8 } : undefined);
        return;
      }
      stick.current = false;
      view.anchor = target;
      // Virtual rows start with estimated heights. Align again after the
      // measured rows and their neighbours have been laid out.
      const align = () => {
        const node = el.querySelector<HTMLElement>('[data-index="' + i + '"]');
        if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top - target.offset;
        else if (virtual) el.scrollTop = list.getOffsetForIndex(i, "start")?.[0] ?? el.scrollTop;
      };
      align();
      const finish = () => {
        align();
        setTarget(undefined);
      };
      // The first frame can still use estimated heights. Let ResizeObserver
      // measure the new set of virtual rows before releasing the anchor.
      let frame = requestAnimationFrame(
        virtual
          ? () => {
              frame = requestAnimationFrame(finish);
            }
          : finish,
      );
      return () => cancelAnimationFrame(frame);
    }
    restore();
    track();
  }, [target, items, offsets, virtual, list, height, restore, track, stick, view, list.range?.startIndex, list.range?.endIndex]);
  useLayoutEffect(() => {
    const el = scroll.current!;
    const observer = new ResizeObserver(restore);
    observer.observe(el.firstElementChild!);
    observer.observe(el);
    return () => observer.disconnect();
  }, [restore]);

  // A thought moves from the live tail into a measured row. Keep its header
  // under the reader until they navigate again, even if the answer grows.
  const readThought = (node: HTMLElement) => {
    const el = scroll.current!;
    const key = node.dataset.thought;
    if (!key || node.classList.contains("open")) {
      release();
      return;
    }
    const offset = node.getBoundingClientRect().top - el.getBoundingClientRect().top;
    reading.current = { key, offset: Math.min(offset, Math.max(0, el.clientHeight - 200)) };
    stick.current = false;
    setAtBottom(false);
  };
  const go = useCallback(
    (p?: PromptMark) => {
      if (!p) return;
      setPicker(false);
      if (p.index < startAt) load(p.index);
      setTarget({ key: p.key, offset: 12 });
    },
    [startAt, load],
  );
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!prompts.length || document.querySelector('[role="dialog"]') || e.defaultPrevented) return;
      if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        e.preventDefault();
        go(prompts[current + (e.key === "ArrowUp" ? -1 : 1)]);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setPicker(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [go, prompts, current]);
  const preserve = () => {
    const el = scroll.current!;
    const top = nodeInView(el);
    if (top?.dataset.row) setTarget({ key: top.dataset.row, offset: top.getBoundingClientRect().top - el.getBoundingClientRect().top });
  };
  const edits = useMemo(() => reportedEdits(items), [items]);
  const rowContent = (index: number, y?: number) => {
    const item = rows[index]!;
    return (
      <div
        key={item.key}
        data-row={item.key}
        data-index={index}
        ref={virtual ? list.measureElement : undefined}
        className="timeline-row"
        style={y != null ? { position: "absolute", top: 0, width: "100%", transform: `translateY(${y}px)` } : undefined}
      >
        {item.kind !== "fold" ? (
          <>
            {render(item)}
            {edits.has(item.key) && (
              <details className="reported">
                <summary>Reported edits · {edits.get(item.key)!.size}</summary>
                <p>Successful edit and write tools only. Links open files that are still available.</p>
                {Array.from(edits.get(item.key)!, (path) => (
                  <div key={path}>
                    <FileLink kind="tool" path={path} />
                  </div>
                ))}
              </details>
            )}
          </>
        ) : (
          <button
            className="turn-fold"
            aria-expanded={item.expanded}
            onClick={(e) => {
              setTarget({ key: item.key, offset: e.currentTarget.getBoundingClientRect().top - scroll.current!.getBoundingClientRect().top });
              history.disclosures.setOpen(item.key, !item.expanded, item.openDetails);
            }}
          >
            {item.expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            {[
              item.ms ? "Worked for " + (item.ms < 1000 ? "<1s" : elapsed(item.ms)) : "Work details",
              item.delay?.pausedMs ? "paused " + (item.delay.pausedMs < 1000 ? "<1s" : elapsed(item.delay.pausedMs)) : "",
              item.delay?.waitingMs ? "waited " + (item.delay.waitingMs < 1000 ? "<1s" : elapsed(item.delay.waitingMs)) : "",
              item.tools ? item.tools + " tool call" + (item.tools === 1 ? "" : "s") : item.count + (item.count === 1 ? " step" : " steps"),
              item.files ? item.files + " file" + (item.files === 1 ? "" : "s") : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </button>
        )}
      </div>
    );
  };
  const marks =
    prompts.length <= 36
      ? prompts
      : Array.from({ length: 36 }, (_, i) => {
          const selected = Math.round((current * 35) / (prompts.length - 1)) === i;
          return prompts[selected ? current : Math.round((i * (prompts.length - 1)) / 35)]!;
        });
  return (
    <div className="chat-scroll-wrap">
      {(items.length > 0 || busy) && (
        <div className="chat-navigator">
          {!!prompts.length && (
            <>
              <button
                className="icon-btn sm"
                aria-label="Previous prompt"
                title="Previous prompt (Alt+↑)"
                disabled={current <= 0}
                onClick={() => go(prompts[current - 1])}
              >
                <ChevronUp size={15} />
              </button>
              <button className="prompt-jump" aria-label="Jump to prompt" title="Jump to prompt (Ctrl+Shift+F)" onClick={() => setPicker(true)}>
                <List size={14} />
                {Math.min(current + 1, prompts.length)} / {prompts.length}
              </button>
              <button
                className="icon-btn sm"
                aria-label="Next prompt"
                title="Next prompt (Alt+↓)"
                disabled={current >= prompts.length - 1}
                onClick={() => go(prompts[current + 1])}
              >
                <ChevronDown size={15} />
              </button>
            </>
          )}
          <select
            value={mode}
            aria-label="Conversation display"
            title={displays.find((d) => d.value === mode)?.description}
            onChange={(e) => {
              if (!stick.current) preserve();
              void useApp.getState().updateSettings({ chatDisplay: e.target.value as ChatDisplay });
            }}
          >
            {displays.map(({ value, label, description }) => (
              <option key={value} value={value} aria-description={description}>
                {label}
              </option>
            ))}
          </select>
        </div>
      )}
      {picker && <PromptList prompts={prompts} go={go} close={() => setPicker(false)} />}
      <div
        className="chat-scroll"
        ref={scroll}
        onScroll={track}
        onWheelCapture={(e) => {
          if (!(e.target as Element).closest(".thinking-body")) release();
        }}
        onPointerDownCapture={(e) => {
          if (!(e.target as Element).closest(".thinking")) release();
        }}
        onKeyDownCapture={(e) => {
          if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) release();
        }}
        onClickCapture={(e) => {
          const thought = (e.target as Element).closest(".thinking-head")?.closest<HTMLElement>("[data-thought]");
          if (thought) readThought(thought);
        }}
      >
        <div className="chat-inner" style={{ fontSize: "var(--chat-font)" }}>
          {startAt > 0 && (
            <button
              className="btn sm older-page"
              onClick={() => {
                preserve();
                const older = prompts.filter((p) => p.index < startAt);
                load(older.length > PAGE_TURNS ? older.at(-PAGE_TURNS)!.index : 0);
              }}
            >
              Load earlier messages
            </button>
          )}
          {!!rows.length && (
            <div className="timeline-list" style={virtual ? { height: height - (startAt ? 52 : 0) } : undefined}>
              {virtual ? list.getVirtualItems().map((r) => rowContent(r.index, r.start - (startAt ? 52 : 0))) : rows.map((_, i) => rowContent(i))}
            </div>
          )}
          {children}
        </div>
      </div>
      {marks.length > 3 && (
        <nav aria-label="Prompt timeline" className="prompt-rail">
          {marks.map((p) => (
            <button key={p.key} tabIndex={-1} title={p.label} aria-label={p.label} aria-current={p === prompts[current]} onClick={() => go(p)} />
          ))}
        </nav>
      )}
      {!atBottom && (
        <button
          className="jump-bottom"
          onClick={() => {
            release();
            stick.current = true;
            const el = scroll.current!;
            el.scrollTop = el.scrollHeight;
            track();
          }}
          aria-label="Jump to latest"
        >
          <ArrowDown size={16} />
        </button>
      )}
    </div>
  );
}

// Per-session chat state: a projection of main-process snapshots + sequenced events.
import { create } from "zustand";
import type { SessionEvent, SessionEventPayload, SessionSnapshot, StreamState } from "@shared/ipc";
import type { ExtensionUiRequest, LiveState, MetricRecord, PiMessage, SessionEntry } from "@shared/types";
import { unpackHistory } from "@shared/history-transfer";
import { mergeEntries } from "@shared/chat-model";
import { invoke } from "../lib/api";
import { openSide } from "../features/session/side";
import { useUi } from "./ui";

export interface Notice {
  id: number;
  level: "info" | "warning" | "error";
  message: string;
  at: number;
}

export interface BashRun {
  startedAt?: number;
  requestId: string;
  command: string;
  output: string;
  done: boolean;
  exitCode: number | null;
  excludeFromContext: boolean;
}

export interface ChatSession {
  loaded: boolean;
  draft?: string;
  entries: SessionEntry[];
  historyToken?: string;
  transcripts: string[];
  activeTranscript: string | null;
  live: LiveState;
  stream: StreamState | null;
  pending: PiMessage[];
  pendingUi: ExtensionUiRequest[];
  metrics: MetricRecord[];
  notices: Notice[];
  bash: BashRun[];
  editorText: string | null;
  /** "append" keeps the user's current draft (restored queue / stopped messages) */
  editorMode: "set" | "append";
  seq: number;
  epoch: string;
}

const EMPTY_LIVE: LiveState = { isStreaming: false, isCompacting: false, steeringQueue: [], followUpQueue: [], statusEntries: {}, widgets: {} };

function emptySession(): ChatSession {
  return {
    loaded: false,
    entries: [],
    transcripts: [],
    activeTranscript: null,
    live: EMPTY_LIVE,
    stream: null,
    pending: [],
    pendingUi: [],
    metrics: [],
    notices: [],
    bash: [],
    editorText: null,
    editorMode: "set",
    seq: 0,
    epoch: "",
  };
}

interface ChatStore {
  sessions: Record<string, ChatSession>;
  load(id: string): Promise<void>;
  applySnapshot(id: string, s: SessionSnapshot): void;
  applyEvent(e: SessionEvent): void;
  dismissNotice(id: string, noticeId: number): void;
  addBash(id: string, run: BashRun): void;
  finishBash(id: string, requestId: string, exitCode: number | null, output?: string): void;
  clearEditorText(id: string): void;
  reset(): void;
  appendToEditor(id: string, text: string): void;
}

let noticeSeq = 0;

function reduce(s: ChatSession, ev: SessionEventPayload): ChatSession {
  switch (ev.kind) {
    case "entries": {
      const entries = unpackHistory(ev.entries);
      return { ...s, historyToken: ev.historyToken, entries: ev.reset ? entries : mergeEntries(s.entries, entries) };
    }
    case "stream":
      return { ...s, stream: ev.stream, pending: ev.pending };
    case "live":
      return { ...s, live: { ...s.live, ...ev.live } };
    case "ui":
      return { ...s, pendingUi: [...s.pendingUi.filter((r) => r.id !== ev.request.id), ev.request] };
    case "uiClosed":
      return { ...s, pendingUi: s.pendingUi.filter((r) => r.id !== ev.requestId) };
    case "notice":
      return { ...s, notices: [...s.notices, { id: ++noticeSeq, level: ev.level, message: ev.message, at: Date.now() }].slice(-6) };
    case "bash":
      return {
        ...s,
        bash: s.bash.map((b) => (b.requestId === ev.requestId ? { ...b, output: (b.output + ev.delta).slice(-200_000) } : b)),
      };
    case "metric":
      return { ...s, metrics: [...s.metrics, ev.record] };
    case "metricsReset":
      return { ...s, metrics: [] };
    case "transcripts":
      return { ...s, transcripts: ev.transcripts, activeTranscript: ev.active };
    case "editorText":
      return { ...s, editorText: ev.text, editorMode: "set" };
    default:
      return s;
  }
}

let recent: string[] = [];
const loading = new Map<string, Promise<void>>();
const TRANSIENT = new Set<SessionEventPayload["kind"]>(["notice", "bash", "editorText", "sideOpen", "sideProgress"]);
/** Events that arrive while a snapshot is being fetched are buffered and replayed after it. */
const buffered = new Map<string, SessionEvent[]>();

export const useChat = create<ChatStore>((set, get) => ({
  sessions: {},
  load: (id) => {
    const existing = loading.get(id);
    if (existing) return existing;
    buffered.set(id, []);
    const cached = get().sessions[id];
    const p = invoke("session:open", { sessionId: id, historyToken: cached?.historyToken })
      .then((snap) => {
        if (snap.reusedHistory && cached) snap.entries = cached.entries;
        get().applySnapshot(id, snap);
        // Replay what arrived during the load: everything newer than the snapshot, plus transient
        // payloads (notices, shell output, editor text) that the snapshot does not contain.
        const replay = (buffered.get(id) ?? [])
          .filter((e) => e.epoch === snap.epoch)
          .map((e) => (e.seq === -1 || e.seq > snap.seq ? e : { ...e, seq: -1, events: e.events.filter((p) => TRANSIENT.has(p.kind)) }))
          .filter((e) => e.events.length)
          .sort((a, b) => (a.seq === -1 ? 0 : a.seq) - (b.seq === -1 ? 0 : b.seq));
        buffered.delete(id);
        for (const e of replay) get().applyEvent(e);
      })
      .finally(() => {
        loading.delete(id);
        buffered.delete(id);
      });
    loading.set(id, p);
    return p;
  },
  applySnapshot: (id, snap) =>
    set((st) => {
      const prev = st.sessions[id] ?? emptySession();
      recent = [id, ...recent.filter((x) => x !== id)].slice(0, 3);
      const sessions = { ...st.sessions };
      for (const [key, s] of Object.entries(sessions)) {
        if (!recent.includes(key) && !s.live.isStreaming && !s.live.isCompacting && !s.pendingUi.length && !s.bash.some((b) => !b.done)) {
          sessions[key] = { ...s, loaded: false, entries: [], metrics: [], historyToken: undefined };
        }
      }
      return {
        sessions: {
          ...sessions,
          [id]: {
            ...prev,
            historyToken: snap.historyToken,
            loaded: true,
            draft: snap.draft,
            entries: unpackHistory(snap.entries),
            transcripts: snap.transcripts,
            activeTranscript: snap.summary.activeTranscript ?? snap.transcripts[0] ?? null,
            live: { ...EMPTY_LIVE, ...snap.live },
            stream: snap.stream,
            pending: snap.pending,
            pendingUi: snap.pendingUi,
            metrics: snap.metrics,
            epoch: snap.epoch,
            seq: snap.seq,
          },
        },
      };
    }),
  applyEvent: (e) => {
    const buf = buffered.get(e.sessionId);
    if (buf) {
      buf.push(e);
      return;
    }
    const cur = get().sessions[e.sessionId];
    if (!cur?.loaded) return; // not open in this window; the next snapshot catches up
    if (cur.epoch && e.epoch !== cur.epoch) {
      // Another controller instance (profile switch / restart): resnapshot, keeping this event.
      void get().load(e.sessionId);
      buffered.get(e.sessionId)?.push(e);
      return;
    }
    // seq -1 = out-of-band update; otherwise detect gaps and resnapshot.
    if (e.seq !== -1 && e.seq <= cur.seq) return;
    if (e.seq !== -1 && e.seq !== cur.seq + 1) {
      void get().load(e.sessionId);
      buffered.get(e.sessionId)?.push(e); // replayed after the snapshot (transient parts at least)
      return;
    }
    let next = cur;
    for (const ev of e.events) {
      next = reduce(next, ev);
      if (ev.kind === "sideProgress") window.dispatchEvent(new CustomEvent("pico-side-progress", { detail: ev.progress }));
      if (ev.kind === "sideOpen") {
        const { route } = useUi.getState();
        if (route.kind === "session" && route.id === e.sessionId) openSide(ev.text);
      }
    }
    if (e.seq !== -1) next = { ...next, seq: e.seq };
    set((st) => ({ sessions: { ...st.sessions, [e.sessionId]: next } }));
  },
  dismissNotice: (id, noticeId) =>
    set((st) => {
      const s = st.sessions[id];
      if (!s) return st;
      return { sessions: { ...st.sessions, [id]: { ...s, notices: s.notices.filter((n) => n.id !== noticeId) } } };
    }),
  addBash: (id, run) =>
    set((st) => {
      const s = st.sessions[id] ?? emptySession();
      return { sessions: { ...st.sessions, [id]: { ...s, bash: [...s.bash, run] } } };
    }),
  finishBash: (id, requestId, exitCode, output) =>
    set((st) => {
      const s = st.sessions[id];
      if (!s) return st;
      return {
        sessions: {
          ...st.sessions,
          [id]: { ...s, bash: s.bash.map((b) => (b.requestId === requestId ? { ...b, done: true, exitCode, output: output ?? b.output } : b)) },
        },
      };
    }),
  reset: () => set({ sessions: {} }),
  appendToEditor: (id, text) =>
    set((st) => {
      const s = st.sessions[id];
      if (!s || !text) return st;
      return { sessions: { ...st.sessions, [id]: { ...s, editorText: text, editorMode: "append" } } };
    }),
  clearEditorText: (id) =>
    set((st) => {
      const s = st.sessions[id];
      if (!s) return st;
      return { sessions: { ...st.sessions, [id]: { ...s, editorText: null, editorMode: "set" } } };
    }),
}));

export const useChatSession = (id: string) => useChat((s) => s.sessions[id]);

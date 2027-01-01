import { create } from "zustand";
import type { TaskProgress, Toast } from "@shared/types";

export type Page = "metrics" | "containers" | "extensions" | "settings" | "profiles";
export type SessionTab = "chat" | "files" | "access" | "permissions" | "container" | "metrics";
export type SettingsSection =
  "appearance" | "sessions" | "providers" | "runtime" | "containers" | "templates" | "skills" | "mcp" | "permissions" | "access" | "shortcuts" | "about";

export type Route = { kind: "home" } | { kind: "session"; id: string; reattaching?: boolean } | { kind: "page"; page: Page; section?: SettingsSection };

interface UiState {
  route: Route;
  sessionTab: Record<string, SessionTab>;
  viewMode: Record<string, "chat" | "terminal">;
  toasts: Toast[];
  tasks: TaskProgress[];
  searchFocusTick: number;
  composerFocusTick: number;
  navigate(route: Route): void;
  setSessionTab(id: string, tab: SessionTab): void;
  setViewMode(id: string, mode: "chat" | "terminal"): void;
  pushToast(t: Toast): void;
  dismissToast(id: string): void;
  upsertTask(t: TaskProgress): void;
  dismissTask(id: string): void;
  focusSearch(): void;
  focusComposer(): void;
}

export const useUi = create<UiState>((set) => ({
  route: { kind: "home" },
  sessionTab: {},
  viewMode: {},
  toasts: [],
  tasks: [],
  searchFocusTick: 0,
  composerFocusTick: 0,
  navigate: (route) => set({ route }),
  setSessionTab: (id, tab) => set((s) => ({ sessionTab: { ...s.sessionTab, [id]: tab } })),
  setViewMode: (id, mode) => set((s) => ({ viewMode: { ...s.viewMode, [id]: mode } })),
  pushToast: (t) => {
    set((s) => ({ toasts: [...s.toasts.filter((x) => x.id !== t.id && !(x.kind === t.kind && x.title === t.title && x.message === t.message)), t].slice(-5) }));
    const ttl = t.kind === "error" ? 9000 : 4500;
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== t.id) })), ttl);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })),
  upsertTask: (t) => {
    set((s) => ({ tasks: [...s.tasks.filter((x) => x.id !== t.id), t] }));
    if (t.state === "done") setTimeout(() => set((s) => ({ tasks: s.tasks.filter((x) => !(x.id === t.id && x.state === "done")) })), 4000);
  },
  dismissTask: (id) => set((s) => ({ tasks: s.tasks.filter((x) => x.id !== id) })),
  focusSearch: () => set((s) => ({ searchFocusTick: s.searchFocusTick + 1 })),
  focusComposer: () => set((s) => ({ composerFocusTick: s.composerFocusTick + 1 })),
}));

let toastSeq = 0;
export function toast(kind: Toast["kind"], title: string, message?: string): void {
  useUi.getState().pushToast({ id: `local-${++toastSeq}`, kind, title, message });
}

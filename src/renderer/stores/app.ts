import { create } from "zustand";
import type { AppState } from "@shared/ipc";
import type { AppSettings, SessionSummary } from "@shared/types";
import { invoke } from "../lib/api";
import { applyTheme } from "../lib/theme";

interface AppStore {
  state: AppState | null;
  sessions: SessionSummary[];
  setState(s: AppState): void;
  setSessions(list: SessionSummary[]): void;
  updateSettings(patch: Partial<AppSettings>): Promise<void>;
}

export const useApp = create<AppStore>((set, get) => ({
  state: null,
  sessions: [],
  setState: (s) => {
    applyTheme(s.settings);
    set({ state: s });
  },
  setSessions: (sessions) => set({ sessions }),
  updateSettings: async (patch) => {
    const cur = get().state;
    if (cur) {
      const optimistic = { ...cur.settings, ...patch };
      applyTheme(optimistic);
      set({ state: { ...cur, settings: optimistic } });
    }
    const settings = await invoke("app:setSettings", patch);
    const now = get().state;
    if (now) {
      applyTheme(settings);
      set({ state: { ...now, settings } });
    }
  },
}));

export const useSettings = () => useApp((s) => s.state?.settings);

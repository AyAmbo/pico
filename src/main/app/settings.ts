import { appearance, bindings } from "@shared/appearance";
import type { AppSettings } from "@shared/types";
import { cleanupSettings } from "@shared/cleanup";
import { readJson, writeJson } from "../core/json-store";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  appearance: appearance(),
  bindings: {},
  delivery: "steer",
  persistStashes: false,
  hardwareAcceleration: true,
  lightShade: 0,
  darkShade: 0,
  uiScale: 1,
  chatFontSize: 15,
  activeProfileId: null,
  sidebarCollapsed: false,
  sidebarWidth: 288,
  archivedExpanded: false,
  sessionStartup: "on-demand",
  cleanupByProfile: {},
  allowHostSessions: false,
  notifyOnFinish: true,
  keepAwake: "ac",
  chatDisplay: "standard",
  networkBackend: "auto",
  customPiPath: null,
  window: { width: 1360, height: 860 },
};

const clamp = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

export function sanitizeSettings(s: AppSettings): AppSettings {
  const cleanup = Object.entries(s.cleanupByProfile ?? {}).filter(([id]) => /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id));
  return {
    ...s,
    appearance: appearance(s.appearance),
    bindings: bindings(s.bindings),
    delivery: s.delivery === "followUp" ? "followUp" : "steer",
    persistStashes: s.persistStashes === true,
    sessionStartup: s.sessionStartup === "on-open" ? "on-open" : "on-demand",
    cleanupByProfile: Object.fromEntries(cleanup.map(([id, value]) => [id, cleanupSettings(value)])),
    hardwareAcceleration: s.hardwareAcceleration !== false,
    theme: s.theme === "light" || s.theme === "dark" || s.theme === "system" ? s.theme : "dark",
    lightShade: clamp(s.lightShade, 0, 1, 0),
    darkShade: clamp(s.darkShade, 0, 1, 0),
    uiScale: clamp(s.uiScale, 0.75, 2, 1),
    chatFontSize: clamp(s.chatFontSize, 11, 24, 15),
    sidebarWidth: clamp(s.sidebarWidth, 220, 520, 288),
    networkBackend: ["auto", "pasta", "slirp4netns", "bridge"].includes(s.networkBackend) ? s.networkBackend : "auto",
    allowHostSessions: !!s.allowHostSessions,
    notifyOnFinish: s.notifyOnFinish !== false,
    chatDisplay: s.chatDisplay === "compact" || s.chatDisplay === "detailed" ? s.chatDisplay : "standard",
    keepAwake: s.keepAwake === "always" || s.keepAwake === "off" ? s.keepAwake : "ac",
    window: { ...DEFAULT_SETTINGS.window, ...(s.window ?? {}) },
  };
}

export class SettingsStore {
  private value: AppSettings;
  constructor(private readonly file: string) {
    this.value = sanitizeSettings(readJson(file, DEFAULT_SETTINGS));
  }
  get(): AppSettings {
    return this.value;
  }
  update(patch: Partial<AppSettings>): AppSettings {
    const next = sanitizeSettings({ ...this.value, ...patch });
    writeJson(this.file, next);
    this.value = next;
    return next;
  }
}

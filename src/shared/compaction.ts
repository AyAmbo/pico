export interface CompactionSettings {
  enabled: boolean;
  reserveTokens: number;
  keepRecentTokens: number;
}

// Defaults and token validation mirror pi's SettingsManager.
export const DEFAULT_COMPACTION: CompactionSettings = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };

export function validTokens(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export interface CompactionSnapshot {
  settings: CompactionSettings;
  hasOverrides: boolean;
}

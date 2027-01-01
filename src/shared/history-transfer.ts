import type { SessionEntry } from "./types";

// Electron copies each nested object through IPC and then the isolated
// preload. A validated JSONL batch can cross both boundaries as one string.
// Keep small live updates in their original form.
export type HistoryBatch = SessionEntry[] | string;
export function packHistory(entries: SessionEntry[]): HistoryBatch {
  if (entries.length < 512) return entries;
  try {
    return JSON.stringify(entries);
  } catch {
    return entries;
  } // Beyond V8's single-string or nesting limit.
}

export function unpackHistory(batch: HistoryBatch): SessionEntry[] {
  return typeof batch === "string" ? JSON.parse(batch) : batch;
}

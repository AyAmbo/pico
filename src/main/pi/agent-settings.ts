import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_COMPACTION, validTokens, type CompactionSettings, type CompactionSnapshot } from "@shared/compaction";
import { formatted, isObject, parseObject, type Fields } from "@shared/model-config";
import { writeText } from "../core/json-store";
import { assertContainedDir, readNoFollow } from "../core/safe-fs";

export function readConfigFile(path: string, maxBytes: number): string | null {
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const r = readNoFollow(path, { maxBytes });
  if (!r || r.size !== r.data.length) throw new Error("Cannot safely read the entire configuration file. Check its size and permissions.");
  return r.data.toString("utf8");
}

export function readAgentSettings(dir: string) {
  const agent = join(dir, "agent");
  assertContainedDir(agent, dir);
  const settings = parseObject(readConfigFile(join(agent, "settings.json"), 8 * 1024 * 1024) ?? "{}");
  return { agent, settings };
}

function compactionFields(settings: Fields) {
  if (settings.compaction === undefined) return {};
  if (!isObject(settings.compaction)) throw new Error("Check the compaction section in pi’s settings.json.");
  return settings.compaction;
}

function checkedCompaction(value: unknown): CompactionSettings {
  if (!isObject(value) || typeof value.enabled !== "boolean" || !validTokens(value.reserveTokens) || !validTokens(value.keepRecentTokens))
    throw new Error("Invalid compaction settings. Token counts must be whole numbers of zero or more.");
  return { enabled: value.enabled, reserveTokens: value.reserveTokens, keepRecentTokens: value.keepRecentTokens };
}

export function readCompaction(dir: string): CompactionSnapshot {
  const fields = compactionFields(readAgentSettings(dir).settings);
  return {
    settings: checkedCompaction({ ...DEFAULT_COMPACTION, ...fields }),
    hasOverrides: isObject(fields.modelOverrides) && Object.keys(fields.modelOverrides).length > 0,
  };
}

export function saveCompaction(dir: string, value: CompactionSettings): CompactionSettings {
  const next = checkedCompaction(value);
  const { agent, settings } = readAgentSettings(dir);
  settings.compaction = { ...compactionFields(settings), ...next };
  writeText(join(agent, "settings.json"), formatted(settings), 0o600);
  return next;
}

// Old host sessions may have created settings.json before the profile had a
// file to link. Keep host-only preferences and copy just the compaction section.
export function syncHostCompaction(dir: string, localPath: string) {
  const { settings } = readAgentSettings(dir);
  if (!isObject(settings.compaction)) return;
  const local = parseObject(readConfigFile(localPath, 8 * 1024 * 1024) ?? "{}");
  const merged = { ...compactionFields(local), ...settings.compaction };
  if (JSON.stringify(local.compaction) !== JSON.stringify(merged)) writeText(localPath, formatted({ ...local, compaction: merged }), 0o600);
}

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

let logFile: string | null = null;
const MAX_BYTES = 5 * 1024 * 1024;

export function initLog(dir: string): void {
  mkdirSync(dir, { recursive: true });
  logFile = join(dir, "pico.log");
  try {
    if (statSync(logFile).size > MAX_BYTES) renameSync(logFile, join(dir, "pico.1.log"));
  } catch {
    /* no log yet */
  }
}

function write(level: string, scope: string, msg: string, extra?: unknown): void {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} [${scope}] ${msg}${extra !== undefined ? ` ${safe(extra)}` : ""}\n`;
  if (process.env.PICO_DEBUG) process.stderr.write(line);
  if (!logFile) return;
  try {
    appendFileSync(logFile, line);
  } catch {
    /* ignore */
  }
}

function safe(v: unknown): string {
  if (v instanceof Error) return `${v.message}\n${v.stack ?? ""}`;
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

export function logger(scope: string) {
  return {
    info: (msg: string, extra?: unknown) => write("INFO", scope, msg, extra),
    warn: (msg: string, extra?: unknown) => write("WARN", scope, msg, extra),
    error: (msg: string, extra?: unknown) => write("ERROR", scope, msg, extra),
    debug: (msg: string, extra?: unknown) => {
      if (process.env.PICO_DEBUG) write("DEBUG", scope, msg, extra);
    },
  };
}

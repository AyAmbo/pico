import { randomUUID } from "node:crypto";
import { accessSync, constants, realpathSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface DataRoot {
  dir: string;
  /** true when the data lives next to the AppImage (or an explicit PICO_DATA_DIR) */
  portable: boolean;
  writable: boolean;
  /** Reason the portable location could not be used */
  fallbackReason?: string;
  /** The portable location is not writable and the user has not chosen a data folder yet */
  needsChoice?: boolean;
  /** The portable location that could not be used (key for the remembered choice) */
  portableCandidate?: string;
}

/** Data folders chosen by the user for AppImage locations that are not writable (host-owned). */
function locationsFile(): string {
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "pico", "data-locations.json");
}

function readLocations(): Record<string, string> {
  try {
    const v = JSON.parse(readFileSync(locationsFile(), "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Remember the data folder for a non-writable portable location. */
export function rememberDataLocation(candidate: string, dir: string): void {
  const file = locationsFile();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify({ ...readLocations(), [candidate]: dir }, null, 2)}\n`, { mode: 0o600 });
}

export function isWritableDir(dir: string): boolean {
  return isWritable(dir);
}

function isWritable(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolution order:
 *  1. PICO_DATA_DIR
 *  2. <dir of the AppImage>/pico-data   (portable mode)
 *  3. <dir of the executable>/pico-data (unpacked builds)
 *  4. <repo>/pico-data                  (development)
 * Falls back to ~/.local/share/pico when the portable location is read-only.
 */
export function resolveDataRoot(opts: { isPackaged: boolean; appPath: string; execPath: string }): DataRoot {
  const root = chooseDataRoot(opts);
  if (root.writable) root.dir = realpathSync(root.dir);
  return root;
}

function chooseDataRoot(opts: { isPackaged: boolean; appPath: string; execPath: string }): DataRoot {
  const env = process.env.PICO_DATA_DIR;
  if (env) {
    const dir = resolve(env);
    return { dir, portable: true, writable: isWritable(dir) };
  }
  let candidate: string;
  if (process.env.APPIMAGE) candidate = join(dirname(process.env.APPIMAGE), "pico-data");
  else if (opts.isPackaged) candidate = join(dirname(opts.execPath), "pico-data");
  else candidate = join(devRoot(opts.appPath), "pico-data");
  if (isWritable(candidate)) return { dir: candidate, portable: true, writable: true };
  const reason = `The folder next to the AppImage (${candidate}) is not writable.`;
  const chosen = readLocations()[candidate];
  if (typeof chosen === "string" && chosen && isWritable(chosen)) return { dir: chosen, portable: false, writable: true, fallbackReason: reason };
  const fallback = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "pico");
  return { dir: fallback, portable: false, writable: isWritable(fallback), fallbackReason: reason, needsChoice: true, portableCandidate: candidate };
}

export interface AppDirs {
  root: string;
  profiles: string;
  runtime: string;
  runtimeBin: string;
  electron: string;
  logs: string;
  tmp: string;
  settingsFile: string;
}

export function appDirs(root: string): AppDirs {
  const d: AppDirs = {
    root,
    profiles: join(root, "profiles"),
    runtime: join(root, "runtime"),
    runtimeBin: join(root, "runtime", "bin"),
    electron: join(root, "electron"),
    logs: join(root, "logs"),
    tmp: join(root, "tmp"),
    settingsFile: join(root, "app.json"),
  };
  for (const p of [d.profiles, d.runtime, d.runtimeBin, d.electron, d.logs, d.tmp]) mkdirSync(p, { recursive: true });
  return d;
}

/** Development: the repository root (first ancestor of appPath containing resources/container). */
export function devRoot(appPath: string): string {
  let dir = appPath;
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "resources", "container"))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return appPath;
}

/** Location of bundled resources (container files, bridge, helper, pi seed). */
export function resourcesDir(opts: { isPackaged: boolean; appPath: string }): string {
  if (opts.isPackaged) return join(process.resourcesPath, "resources");
  return join(devRoot(opts.appPath), "resources");
}

export function newId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 12);
}

export function exists(p: string): boolean {
  return existsSync(p);
}

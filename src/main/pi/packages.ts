import { gt, valid, validRange, maxSatisfying } from "semver";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { PackageInfo } from "@shared/types";
import type { CommandResult } from "@shared/ipc";
import { assertContainedDir, isInside, readTextNoFollow } from "../core/safe-fs";
import type { ResourceService } from "./resources";
import { hostAgentPath, type Sandbox } from "./sandbox";

interface HelperPackage {
  source: string;
  name: string;
  installedPath: string | null;
  installedVersion: string | null;
  description: string | null;
  filtered: boolean;
}

function kindOf(source: string): PackageInfo["kind"] {
  if (source.startsWith("npm:")) return "npm";
  if (source.startsWith("git:") || /^https?:\/\//.test(source) || source.startsWith("git@")) return "git";
  return "local";
}

export function isValidSource(source: string): boolean {
  const s = source.trim();
  return /^npm:(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[\w.\-^~<>=*]+)?$/i.test(s) || /^(git:|https?:\/\/|git@)[^\s]+$/.test(s) || (isAbsolute(s) && !s.includes("\n"));
}

export function npmTarget(source: string, name: string) {
  const suffix = source.slice(("npm:" + name).length);
  return suffix.startsWith("@") ? suffix.slice(1) : "";
}

async function newerVersion(pkg: PackageInfo) {
  const current = pkg.installedVersion;
  if (!current || !valid(current)) return;
  const target = npmTarget(pkg.source, pkg.name);
  if (valid(target)) return;
  const range = target && validRange(target);
  const suffix = range ? "" : "/" + encodeURIComponent(target || "latest");
  const res = await fetch("https://registry.npmjs.org/" + encodeURIComponent(pkg.name) + suffix, {
    signal: AbortSignal.timeout(8000),
    headers: range ? { Accept: "application/vnd.npm.install-v1+json" } : undefined,
  });
  if (!res.ok) return;
  const data = (await res.json()) as { version?: string; versions?: Record<string, unknown> };
  const version = range ? maxSatisfying(Object.keys(data.versions ?? {}), range) : data.version;
  return version && valid(version) && gt(version, current) ? version : undefined;
}

const LOCAL_DIR = "local-packages";

/** Package sources may come from imported settings. Only our own single
 * directory names are eligible for host-side cleanup. */
function removeManagedCopy(profileDir: string, source: string): void {
  const prefix = `./${LOCAL_DIR}/`;
  if (!source.startsWith(prefix)) return;
  const name = source.slice(prefix.length);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name === "." || name === "..") return;
  const agent = join(profileDir, "agent");
  const base = join(agent, LOCAL_DIR);
  if (!existsSync(base)) return;
  assertContainedDir(agent, profileDir);
  assertContainedDir(base, agent);
  const dir = join(base, name);
  if (!existsSync(dir)) return;
  assertContainedDir(dir, base);
  rmSync(dir, { recursive: true });
}

/**
 * Extension package management for a profile using pi's own CLI.
 * Local packages are first copied into the profile (`agent/local-packages/<name>`), so a profile
 * stays self-contained and sessions never need mounts outside it.
 */
export class PackageService {
  constructor(
    private readonly sandbox: Sandbox,
    private readonly resources: ResourceService,
  ) {}

  async list(profileDir: string, checkUpdates: boolean): Promise<PackageInfo[]> {
    const pkgs = await this.sandbox.helper<HelperPackage[]>(profileDir, "packages", (d) => ({ agentDir: d.agent, cwd: "/tmp" }));
    const out: PackageInfo[] = pkgs.map((p) => ({
      source: p.source,
      name: p.name,
      pinned: kindOf(p.source) === "npm" && !!valid(npmTarget(p.source, p.name)),
      kind: kindOf(p.source),
      installedVersion: p.installedVersion ?? undefined,
      installedPath: p.installedPath ? (hostAgentPath(profileDir, p.installedPath) ?? undefined) : undefined,
      description: p.description ?? undefined,
      filtered: p.filtered,
    }));
    if (checkUpdates) {
      await Promise.all(
        out
          .filter((p) => p.kind === "npm")
          .map(async (p) => {
            try {
              p.latestVersion = await newerVersion(p);
            } catch {
              /* offline */
            }
          }),
      );
    }
    return out;
  }

  private async runPi(profileDir: string, args: string[], onLog: (s: string) => void): Promise<CommandResult> {
    try {
      const r = await this.sandbox.pi(profileDir, args, { network: true, writableAgent: true, cwdAgent: true, timeoutMs: 15 * 60_000, onLog });
      return { ok: r.code === 0, message: (r.code === 0 ? r.stdout : r.stderr || r.stdout).trim().slice(-2000) };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  async install(profileDir: string, source: string, onLog: (s: string) => void): Promise<CommandResult> {
    const s = source.trim();
    if (!isValidSource(s)) return { ok: false, message: "Use npm:<package>, git:<repo>, an https URL or an absolute folder path." };
    if (!isAbsolute(s)) {
      const r = await this.runPi(profileDir, ["install", s], onLog);
      await this.resources.refresh(profileDir);
      return r;
    }
    // Local package: copy plain files into the profile and install that copy (pi runs with the
    // agent dir as working directory, so "./local-packages/<name>" means the same everywhere).
    let folder: string;
    try {
      folder = realpathSync(s);
      if (!lstatSync(folder).isDirectory()) throw new Error("Not a directory");
    } catch {
      return { ok: false, message: "Choose an existing package folder." };
    }
    const profileRoot = realpathSync(profileDir);
    if (isInside(folder, profileRoot) || isInside(profileRoot, folder)) {
      return { ok: false, message: "Choose a package folder separate from the pico profile." };
    }
    const name = basename(folder).replace(/[^A-Za-z0-9._-]/g, "_") || "package";
    const base = join(profileDir, "agent", LOCAL_DIR);
    const dest = join(base, name);
    assertContainedDir(join(profileDir, "agent"), profileDir);
    mkdirSync(base, { recursive: true });
    assertContainedDir(base, profileDir);
    // A fixed backup name can collide with another installed extension.
    const backupDir = mkdtempSync(join(base, ".install-"));
    const backup = join(backupDir, "previous");
    if (lstatSync(dest, { throwIfNoEntry: false })) renameSync(dest, backup);
    onLog(`Copying ${folder} into the profile…\n`);
    let r: CommandResult;
    try {
      cpSync(folder, dest, {
        recursive: true,
        verbatimSymlinks: true,
        filter: (path) =>
          !relative(folder, path)
            .split(sep)
            .some((part) => part === "node_modules" || part === ".git"),
      });
      r = await this.runPi(profileDir, ["install", `./${LOCAL_DIR}/${name}`], onLog);
    } catch (err) {
      r = { ok: false, message: (err as Error).message };
    }
    // The installer had write access to the profile. Recheck before cleanup.
    assertContainedDir(join(profileDir, "agent"), profileDir);
    assertContainedDir(base, join(profileDir, "agent"));
    assertContainedDir(backupDir, base);
    if (!r.ok) {
      // Keep the previously installed copy when the new one fails.
      rmSync(dest, { recursive: true, force: true });
      if (lstatSync(backup, { throwIfNoEntry: false })) renameSync(backup, dest);
    }
    rmSync(backupDir, { recursive: true, force: true });
    await this.resources.refresh(profileDir);
    return r;
  }

  async update(profileDir: string, source: string | undefined, onLog: (s: string) => void): Promise<CommandResult> {
    const r = await this.runPi(profileDir, source ? ["update", source] : ["update", "--extensions"], onLog);
    await this.resources.refresh(profileDir);
    return r;
  }

  async remove(profileDir: string, source: string, onLog: (s: string) => void): Promise<CommandResult> {
    const r = await this.runPi(profileDir, ["remove", source], onLog);
    if (r.ok) removeManagedCopy(profileDir, source);
    await this.resources.refresh(profileDir);
    return r;
  }

  /** README of an installed package (data only, never follows symlinks out of the profile). */
  readme(profileDir: string, installedPath: string | undefined): string | null {
    if (!installedPath || !isInside(installedPath, join(profileDir, "agent"))) return null;
    try {
      assertContainedDir(join(profileDir, "agent"), profileDir);
      assertContainedDir(installedPath, join(profileDir, "agent"));
    } catch {
      return null;
    }
    for (const name of ["README.md", "readme.md", "Readme.md"]) {
      const text = readTextNoFollow(join(installedPath, name), 200_000);
      if (text != null) return text;
    }
    return null;
  }
}

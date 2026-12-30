import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { NetworkBackend } from "@shared/types";
import type { Podman } from "../container/podman";
import { readJsonRaw } from "../core/json-store";
import { logger } from "../core/log";
import { isInside } from "../core/safe-fs";
import { isPiVersion, PI_PACKAGE, type PiRuntime } from "./runtime";

const log = logger("pi-update");
const INSTALL = "/install";
const INSTALLER = "/opt/pico-pnpm";
// Exercise the imports and argument contract used by the session bridge in
// a read-only offline worker. None of the candidate code runs on the host.
export const sdkProbe = `
  import {createRequire} from "node:module";
  import {pathToFileURL} from "node:url";
  const dir="${INSTALL}/node_modules/${PI_PACKAGE}";
  const pi=await import(dir+"/dist/index.js");
  for(const name of ["InteractiveMode","SessionManager","SettingsManager","createAgentSessionRuntime","createAgentSessionServices","createAgentSessionFromServices","createBashTool","getAgentDir","initTheme","parseArgs","resolveModelScopeWithDiagnostics"]){
    if(typeof pi[name]!=="function") throw Error("Missing session API "+name);
  }
  const {builtInExtensions}=await import(dir+"/dist/extensions/index.js");
  const tui=createRequire(dir+"/package.json").resolve("@earendil-works/pi-tui");
  if(!Array.isArray(builtInExtensions)||typeof (await import(pathToFileURL(tui))).StdinBuffer!=="function")throw Error("Incompatible pi extensions or terminal");
  const flags=pi.parseArgs(["--session","test.jsonl","--session-dir","/tmp","--no-extensions","--no-skills","--no-prompt-templates","--no-approve"]);
  if(flags.session!=="test.jsonl"||flags.sessionDir!=="/tmp"||!flags.noExtensions||!flags.noSkills||!flags.noPromptTemplates||flags.projectTrustOverride!==false)throw Error("Incompatible session options");
  console.log("session-ok");
`;
const STAGING = ".pico-update-";

type Progress = (line: string) => void;

// Scope cleanup to one attempt in one portable installation, even after an unexpected exit.
// Never take a container name or ID from files the installer can write.
function workerLabel(work: string): string {
  return `pico.updater=${createHash("sha256").update(work).digest("hex")}`;
}

/** This installer must also work before the first pi installation, without a profile or host fallback. */
export class PiUpdater {
  private work: string | null = null;
  private closing = false;

  constructor(
    private readonly runtime: PiRuntime,
    private readonly podman: Podman,
    private readonly ensureImage: () => Promise<string>,
    private readonly network: () => NetworkBackend,
  ) {}

  get busy(): boolean {
    return this.work !== null;
  }

  private async stopWorker(work: string): Promise<void> {
    const r = await this.podman.exec(["rm", "--force", "--time=1", "--ignore", "--filter", `label=${workerLabel(work)}`], { timeoutMs: 8_000 });
    if (r.code !== 0) throw new Error(`Could not remove the pi update container. ${r.stderr.slice(-300)}`);
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    if (this.work) await this.stopWorker(this.work);
  }

  /** Recover scratch space after a power loss. Podman also enforces a lifetime independently of the app. */
  async cleanInterrupted(): Promise<void> {
    if (this.busy) return;
    // Older releases staged inside pi/. Recover both locations on upgrade.
    for (const root of [dirname(this.runtime.versionsDir), this.runtime.versionsDir]) {
      for (const name of await readdir(root)) {
        if (!/^\.pico-update-[A-Za-z0-9]{6}$/.test(name)) continue;
        const work = join(root, name);
        await this.stopWorker(work);
        await rm(work, { recursive: true, force: true });
      }
    }
  }

  async install(version: string, onLog: Progress): Promise<void> {
    if (!isPiVersion(version)) throw new Error("Invalid pi version");
    if (this.busy || this.closing) throw new Error("Another pi update is in progress or pico is closing.");
    if (this.runtime.installedVersions().includes(version)) {
      this.runtime.activate(version);
      return;
    }

    const previous = this.runtime.activeVersion();
    // Never expose an in-progress install to a session's runtime mount.
    const work = mkdtempSync(join(dirname(this.runtime.versionsDir), STAGING));
    this.work = work;
    try {
      const info = await this.podman.info(true);
      if (!info.available) throw new Error(`Installing pi requires Podman, even in host mode. ${info.error ?? "Check Podman and retry."}`);
      const network = await this.podman.networkBackend(this.network());
      if (!["pasta", "slirp4netns", "bridge"].includes(network)) throw new Error("Unsupported update network.");
      const installer = this.runtime.installer();
      if (!existsSync(installer)) throw new Error("The bundled pnpm installer is missing. Reinstall pico and try again.");
      if (work.includes(":") || installer.includes(":")) throw new Error("Podman cannot mount an update path containing a colon.");
      const image = await this.ensureImage();
      const stage = join(work, "install");
      mkdirSync(stage, { mode: 0o700 });
      writeFileSync(join(stage, "package.json"), JSON.stringify({ name: "pico-pi-runtime", private: true, dependencies: { [PI_PACKAGE]: version } }));
      // Keep the content store outside the installation. Copied, hoisted files work on portable
      // drives and let checkInstallation reject every link, including links inside .bin.
      // Pi publishes its sibling packages together. Allow that release immediately
      // while retaining pnpm's default waiting period for third-party dependencies.
      writeFileSync(
        join(stage, "pnpm-workspace.yaml"),
        [
          "nodeLinker: hoisted",
          "packageImportMethod: copy",
          "preferSymlinkedExecutables: false",
          "minimumReleaseAgeExclude: ['@earendil-works/pi-*']",
          "",
        ].join("\n"),
      );

      onLog("Installing pi in a temporary Podman container…\n");
      await this.runWorker(
        image,
        network,
        900,
        ["-v", `${installer}:${INSTALLER}:ro,nodev,nosuid`, "-v", `${stage}:${INSTALL}:rw,nodev,nosuid,noexec`],
        [
          INSTALLER,
          "install",
          "--registry=https://registry.npmjs.org/",
          "--store-dir=/tmp/store",
          "--ignore-scripts",
          "--ignore-pnpmfile",
          "--prod",
          "--reporter=append-only",
        ],
        onLog,
      );

      onLog("Checking the installed files and starting pi offline…\n");
      const entry = await checkInstallation(stage, version);
      const reported = await this.runWorker(
        image,
        "none",
        30,
        ["-v", `${stage}:${INSTALL}:ro,nodev,nosuid`],
        ["/usr/local/bin/node", join(INSTALL, entry), "--version"],
        onLog,
      );
      if (reported.trim() !== version) throw new Error(`The installed pi CLI did not report version ${version}.`);
      if (this.closing) throw new Error("Update cancelled while closing pico.");

      const sdk = await this.runWorker(
        image,
        "none",
        30,
        ["-v", `${stage}:${INSTALL}:ro,nodev,nosuid`],
        ["/usr/local/bin/node", "--input-type=module", "--eval", sdkProbe],
        onLog,
      );
      if (sdk.trim() !== "session-ok") throw Error("The pi session compatibility check failed.");
      if (this.closing) throw Error("Update cancelled while closing pico.");
      this.runtime.publish(stage, version);
      await this.runtime.prune(previous).catch((error) => log.warn("Could not remove older pi versions", error));
    } finally {
      await rm(work, { recursive: true, force: true }).catch((error) => log.warn("Could not clean pi update directory", error));
      this.work = null;
    }
  }

  private async runWorker(
    image: string,
    network: string,
    seconds: number,
    mounts: string[],
    [entrypoint, ...args]: [string, ...string[]],
    onLog: Progress,
  ): Promise<string> {
    if (!this.work || this.closing) throw new Error("Update cancelled while closing pico.");
    // Keep Podman's own timeout in case the app exits before its process timer fires.
    const options = [
      "run",
      "--rm",
      "--pull=never",
      "--label",
      workerLabel(this.work),
      "--timeout",
      String(seconds),
      "--network",
      network,
      "--read-only",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=128",
      "--cpus=2",
      "--memory=1g",
      "--http-proxy=false",
      "--unsetenv-all",
      "-e",
      "HOME=/tmp",
      "-e",
      "PATH=/usr/local/bin:/usr/bin:/bin",
      ...mounts,
      "-w",
      INSTALL,
      "--entrypoint",
      entrypoint,
      image,
      ...args,
    ];
    try {
      const result = await this.podman.exec(options, { timeoutMs: seconds * 1000 + 5000, onLog });
      if (result.timedOut) throw new Error("The pi update timed out. Check connectivity and try again.");
      if (result.code !== 0) {
        // The task already displays the worker's output. Keep the summary short and actionable.
        if (result.code === 125) throw new Error("Podman could not run the pi update container. Check the container settings and retry.");
        if (network === "none") throw new Error("The new pi version failed its offline startup check and was not activated.");
        if (/ERR_PNPM_NO_MATURE_MATCHING_VERSION/.test(result.stderr + result.stdout))
          throw new Error("A dependency is less than 24 hours old. Try again later. The active version is unchanged.");
        if (/ERR_PNPM_NO_MATCHING_VERSION|ERR_PNPM_FETCH_404/.test(result.stderr + result.stdout))
          throw new Error("The requested package version is unavailable from npm. Check for updates and try again.");
        throw new Error("Pi installation failed. The active version is unchanged.");
      }
      return result.stdout;
    } catch (error) {
      // --rm handles normal exits. A killed or disconnected Podman client can leave its worker alive.
      if (!this.closing) await this.stopWorker(this.work);
      throw error;
    }
  }
}

/** Validate after its last writer exits, before reading any package paths. */
async function checkInstallation(stage: string, version: string): Promise<string> {
  const dirs = [stage];
  while (dirs.length) {
    const dir = dirs.pop()!;
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      const stat = await lstat(path);
      if (stat.isDirectory()) dirs.push(path);
      else if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o6000) !== 0) throw new Error("Unsafe file in the pi update.");
    }
  }
  const pkg = join(stage, "node_modules", PI_PACKAGE);
  const manifest = readJsonRaw<{ name?: string; version?: string; bin?: string | { pi?: string } }>(join(pkg, "package.json"));
  if (manifest?.name !== PI_PACKAGE || manifest.version !== version) throw new Error(`The downloaded package does not match pi ${version}.`);
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.pi;
  if (typeof bin !== "string" || isAbsolute(bin) || !isInside(join(pkg, bin), pkg)) throw new Error("Invalid pi CLI path.");
  const path = join(pkg, bin);
  if (!(await lstat(path).catch(() => null))?.isFile()) throw new Error("The pi update is missing its CLI.");
  return relative(stage, path);
}

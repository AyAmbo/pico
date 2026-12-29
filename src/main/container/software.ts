import { packageList, validPackage, type SoftwareInfo, type Family } from "@shared/templates";
import type { LaunchPlan } from "../sessions/launch";
import type { Podman } from "./podman";

// All inspection and modification of user-controlled binaries, links and package
// metadata happens inside the verified worker under the session's own user.
const initialize = `
set -eu
cd /pico/tools
mkdir -p .local/bin bin .cache
if [ -f /usr/lib/python3/dist-packages/pip/__init__.py ] && [ ! -x python/bin/pip ]; then
  /usr/bin/python3 -m venv --without-pip --system-site-packages /pico/tools/python
  for cmd in pip3 pip; do
    printf '%s\\n' '#!/bin/sh' 'exec /pico/tools/python/bin/python -m pip "$@"' > python/bin/$cmd
    chmod +x python/bin/$cmd
  done
fi
`;

const inspectTools = `
const fs=require("node:fs"), {execFileSync}=require("node:child_process");
const list=(path)=>fs.existsSync(path)?fs.readdirSync(path):[];
const root="/pico/tools";
const npm=[];
for (const path of [root+"/.local/lib/node_modules","/usr/local/lib/node_modules"]) {
  for(const name of list(path)){
    if(name.startsWith("@"))for(const child of list(path+"/"+name))npm.push(name+"/"+child);
    else if(!["npm","corepack"].includes(name))npm.push(name);
  }
}
const pnpmHome=root+"/.local/pnpm";
if(fs.existsSync(pnpmHome+"/global") && fs.existsSync("/usr/local/bin/pnpm")){
  try {
    const tools=execFileSync("/usr/local/bin/pnpm",["list","--global","--json","--depth=0"],{
      cwd:"/tmp",encoding:"utf8",timeout:5000,
      env:{HOME:"/tmp",PNPM_HOME:pnpmHome,PATH:pnpmHome+"/bin:/usr/local/bin:/usr/bin:/bin"},
    });
    for(const entry of JSON.parse(tools))npm.push(...Object.keys(entry.dependencies||{}));
  } catch { /* An incomplete global install must not hide the rest of the inventory. */ }
}
const pip=[];
for(const lib of [root+"/python/lib",root+"/.local/lib","/usr/local/lib"]){
  for(const version of list(lib).filter(s=>/^python3[.]\\d+$/.test(s))){
    for(const dir of ["site-packages","dist-packages"]){
      for(const entry of list(lib+"/"+version+"/"+dir)){
        if(entry.endsWith(".dist-info")){
          const name=entry.split("-")[0].replaceAll("_","-");
          if(!["pip","setuptools","wheel"].includes(name))pip.push(name);
        }
      }
    }
  }
}
const size=(dir)=>fs.existsSync(dir)?Number(execFileSync("/usr/bin/du",["-skx",dir],{encoding:"utf8"}).split("\\t")[0])*1024:0;
const apt=execFileSync("/usr/bin/apt-mark",["showmanual"],{encoding:"utf8"}).trim().split("\\n");
console.log(JSON.stringify({apt,npm,pip,toolsBytes:size(root),cacheBytes:size(root+"/.cache")}));
`;

export type Worker = { name: string; user: string | null; persistent: boolean };
export class SoftwareService {
  private baselines = new Map<string, Promise<Set<string>>>();
  private errors = new Map<string, string>();
  private attempted = new Map<string, string>();
  constructor(
    private podman: Podman,
    private owner: string,
  ) {}

  private async active(name: string) {
    const s = await this.podman.state(name);
    if (s.state !== "running") return null;
    if (!s.id || s.owner !== this.owner || s.networkFor || !s.image) throw new Error("Cannot verify this session container.");
    return { id: s.id, image: s.image };
  }

  private async exec(worker: Worker, id: string, cmd: string[], timeoutMs = 15000) {
    const user = worker.user ? ["--user", worker.user] : [];
    const r = await this.podman.exec(["exec", ...user, "-w", "/", "-e", "DEBIAN_FRONTEND=noninteractive", id, "/usr/local/bin/pico-run", ...cmd], {
      timeoutMs,
    });
    if (r.code !== 0) throw new Error(r.timedOut ? "The package command timed out." : (r.stderr || r.stdout || "Package command failed.").trim().slice(-520));
    return r.stdout;
  }

  private baseline(image: string) {
    let job = this.baselines.get(image);
    if (!job) {
      job = this.podman
        .exec(["run", "--rm", "--network", "none", "--pull=never", "--read-only", "--cap-drop=ALL", "--entrypoint", "/usr/bin/apt-mark", image, "showmanual"])
        .then((r) => {
          if (r.code !== 0) throw new Error("Could not read the template package list. " + r.stderr.slice(-250));
          return new Set(r.stdout.trim().split("\n"));
        })
        .catch((e) => {
          this.baselines.delete(image);
          throw e;
        });
      this.baselines.set(image, job);
    }
    return job;
  }

  private async missing(w: Worker, id: string, remember: string[]) {
    if (!remember.length) return [];
    const result = await this.exec(w, id, ["/usr/bin/dpkg-query", "-W", "-f=\${Package} \${db:Status-Status}\\n"]);
    const installed = new Set(
      result
        .split("\n")
        .filter((l) => l.endsWith(" installed"))
        .map((l) => l.split(" ")[0]),
    );
    return remember.filter((p) => !installed.has(p));
  }

  async list(w: Worker, remember: string[]): Promise<SoftwareInfo> {
    const current = await this.active(w.name);
    const error = this.errors.get(w.name);
    if (!current) return { running: false, apt: [], pip: [], npm: [], missing: [], error };
    const [baseline, output, missing] = await Promise.all([
      this.baseline(current.image),
      this.exec(w, current.id, ["/usr/local/bin/node", "-e", inspectTools]),
      this.missing(w, current.id, remember),
    ]);
    const data = JSON.parse(output);
    const names = (k: Family) => [...new Set<string>((data[k] as unknown[]).filter((n): n is string => validPackage(k, n)))].sort();
    const bytes = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined);
    return {
      running: true,
      apt: names("apt").filter((n) => !baseline.has(n)),
      pip: names("pip"),
      npm: names("npm"),
      missing,
      error: missing.length ? error : undefined,
      toolsBytes: w.persistent ? bytes(data.toolsBytes) : undefined,
      cacheBytes: w.persistent ? bytes(data.cacheBytes) : undefined,
    };
  }

  async clearCache(w: Worker) {
    const current = await this.active(w.name);
    if (!w.persistent || !current) throw new Error("Start a template session before clearing the cache.");
    await this.exec(w, current.id, ["/bin/rm", "-rf", "--", "/pico/tools/.cache"], 60000);
  }

  /** Run only after ContainerRuntime verifies the worker's network. No network
   * or user override, even when the mirror or a package is unavailable. */
  async prepare(plan: LaunchPlan, user: string | null, packages: string[], retry = false): Promise<string | undefined> {
    const w = { name: plan.containerName, persistent: !!plan.env.PICO_TOOLS_DIR, user };
    const remember = packageList("apt", packages);
    if (!w.persistent && !remember.length) return;
    const current = await this.active(w.name);
    if (!current) throw new Error("The session container stopped while preparing tools.");
    const { id } = current;
    if (w.persistent && !retry) await this.exec(w, id, ["/bin/sh", "-ec", initialize]);
    const key = id + ":" + remember.join(",");
    if (!retry && this.attempted.get(w.name) === key) return;
    this.attempted.set(w.name, key);
    this.errors.delete(w.name);
    if (!remember.length) return;
    try {
      const missing = await this.missing(w, id, remember);
      if (!missing.length) return;
      if (user) throw new Error("The agent does not have root access inside this worker.");
      const apt = [
        "/usr/bin/timeout",
        "45",
        "/usr/bin/apt-get",
        "-o",
        "Acquire::Retries=0",
        "-o",
        "Acquire::http::Timeout=8",
        "-o",
        "Acquire::https::Timeout=8",
      ];
      await this.exec(w, id, [...apt, "update"], 50000);
      await this.exec(w, id, [...apt, "-y", "--no-install-recommends", "--no-remove", "install", "--", ...missing], 50000);
      const left = await this.missing(w, id, remember);
      if (left.length) throw new Error("Still missing " + left.join(", "));
    } catch (error) {
      const message = "Could not restore all APT packages. " + (error as Error).message;
      this.errors.set(w.name, message);
      return message;
    }
  }
}

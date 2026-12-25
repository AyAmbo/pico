// pico helper: runs pi SDK operations out-of-process (never inside Electron main).
// Invoked as:  ELECTRON_RUN_AS_NODE=1 <electron> pi-helper.mjs <piPackageDir> <command> <jsonArgs>
// Prints exactly one JSON line on stdout: {"ok":true,"result":…} or {"ok":false,"error":"…"}.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const BUILTIN_EXTENSIONS = ["mcp", "llama.cpp", "codemode", "tool-search"];

const [, , piDir, command, rawArgs] = process.argv;

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function frontmatter(file) {
  try {
    const text = readFileSync(file, "utf8");
    const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
    if (!m) return {};
    const fm = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
      if (kv) fm[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
    }
    return fm;
  } catch {
    return {};
  }
}

function packageJsonFor(path) {
  let dir = statSync(path, { throwIfNoEntry: false })?.isDirectory() ? path : dirname(path);
  for (let i = 0; i < 6 && dir && dir !== "/"; i++) {
    const pj = join(dir, "package.json");
    if (existsSync(pj)) {
      try {
        return { dir, json: JSON.parse(readFileSync(pj, "utf8")) };
      } catch {
        return null;
      }
    }
    dir = dirname(dir);
  }
  return null;
}

/**
 * A package manager for read-only inspection. It never runs the profile's own `npmCommand`
 * (profiles can be imported, and this may run outside a container), and it works in a fresh, empty
 * directory, so no project settings (`.pi/` in a shared folder like /tmp) are picked up.
 */
function inspectionPackageManager(pi, agentDir) {
  const cwd = mkdtempSync(join(tmpdir(), "pico-helper-"));
  process.on("exit", () => rmSync(cwd, { recursive: true, force: true }));
  const settingsManager = pi.SettingsManager.create(cwd, agentDir);
  settingsManager.getNpmCommand = () => undefined;
  return new pi.DefaultPackageManager({ cwd, agentDir, settingsManager, commandOutput: "silent", builtinExtensions: BUILTIN_EXTENSIONS });
}

async function loadPi() {
  const entry = join(piDir, "dist", "index.js");
  return import(pathToFileURL(entry).href);
}

async function resolveResources(pi, { agentDir }) {
  const pm = inspectionPackageManager(pi, agentDir);
  const resolved = await pm.resolve(async () => "skip");
  const describe = (r, kind) => {
    const meta = r.metadata ?? {};
    const base = {
      path: r.path,
      enabled: r.enabled,
      source: meta.source ?? "",
      scope: meta.scope ?? "",
      origin: meta.origin ?? "",
      baseDir: meta.baseDir ?? meta.packageRoot ?? null,
    };
    if (kind === "skill") {
      const file = statSync(r.path, { throwIfNoEntry: false })?.isDirectory() ? join(r.path, "SKILL.md") : r.path;
      const fm = frontmatter(file);
      return { ...base, name: fm.name || basename(r.path).replace(/\.md$/, ""), description: fm.description ?? "" };
    }
    if (kind === "prompt") {
      const fm = frontmatter(r.path);
      return { ...base, name: basename(r.path).replace(/\.md$/, ""), description: fm.description ?? "" };
    }
    const pkg = r.path.startsWith("builtin:") ? null : packageJsonFor(r.path);
    return { ...base, packageName: pkg?.json?.name ?? null, packageVersion: pkg?.json?.version ?? null };
  };
  return {
    extensions: resolved.extensions.map((r) => describe(r, "extension")),
    skills: resolved.skills.map((r) => describe(r, "skill")),
    prompts: resolved.prompts.map((r) => describe(r, "prompt")),
    installFailures: resolved.installFailures ?? [],
    builtins: BUILTIN_EXTENSIONS,
  };
}

async function listPackages(pi, { agentDir }) {
  const pm = inspectionPackageManager(pi, agentDir);
  return pm
    .listConfiguredPackages()
    .filter((p) => p.scope === "user")
    .map((p) => {
      let version = null;
      let description = null;
      let name = p.source;
      if (p.installedPath) {
        const pj = packageJsonFor(p.installedPath);
        version = pj?.json?.version ?? null;
        description = pj?.json?.description ?? null;
        name = pj?.json?.name ?? name;
      }
      return { source: p.source, name, installedPath: p.installedPath ?? null, installedVersion: version, description, filtered: p.filtered };
    });
}

async function branch(pi, { file, leafId }) {
  const sm = pi.SessionManager.open(file, dirname(file));
  const path = sm.createBranchedSession(leafId);
  // pi can defer file creation until the first message. Preserve setup-only forks too.
  if (path && !existsSync(path)) {
    const rows = [sm.getHeader(), ...sm.getEntries()];
    writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", { mode: 0o600, flag: "wx" });
  }
  return { path };
}

async function readme(_pi, { dir }) {
  for (const name of ["README.md", "readme.md", "Readme.md"]) {
    const f = join(dir, name);
    if (existsSync(f)) return readFileSync(f, "utf8").slice(0, 200_000);
  }
  return null;
}

async function listDir(_pi, { dir }) {
  return readdirSync(dir);
}

// Read static catalog metadata only. Never resolve a profile key or import a
// profile's extensions when enumerating choices on the Add provider screen.
async function catalog(pi) {
  const dir = mkdtempSync(join(tmpdir(), "pico-catalog-"));
  try {
    const rt = await pi.ModelRuntime.create({
      modelsPath: null,
      authPath: join(dir, "auth.json"),
      modelsStorePath: join(dir, "catalog"),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const providers = rt.getProviders().map(({ id, name }) => ({ id, name }));
    const models = ["chat", "image", "classifier"].flatMap((type) =>
      rt
        .getModelsOfType(type)
        .map(({ provider, id, name, api, baseUrl, reasoning, input, contextWindow, maxTokens, cost }) => ({
          type,
          provider,
          id,
          name,
          api,
          baseUrl,
          reasoning,
          input,
          contextWindow,
          maxTokens,
          cost,
        })),
    );
    return { providers, models };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const commands = { catalog, resolve: resolveResources, packages: listPackages, branch, readme, listDir };

try {
  const fn = commands[command];
  if (!fn) throw new Error(`unknown command ${command}`);
  const args = rawArgs ? JSON.parse(rawArgs) : {};
  const pi = command === "readme" || command === "listDir" ? null : await loadPi();
  const result = await fn(pi, args);
  await new Promise((resolve) => process.stdout.write(JSON.stringify({ ok: true, result }) + "\n", resolve));
  process.exit(0);
} catch (err) {
  out({ ok: false, error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
}

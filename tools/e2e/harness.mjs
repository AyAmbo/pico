// Launches the built pico app with Playwright for E2E checks and README screenshots.
// Requires `npm run build`, a display (use xvfb-run) and the mock LLM server.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { existsSync, copyFileSync, mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Podman's pasta host mapping is outside the physical LAN. Give only the
 * disposable LAN test session access to that one extra address. */
export function mockLan(url) {
  return url.hostname === "host.containers.internal" ? { network: "lan", lanSubnets: ["169.254.1.2/32"] } : { network: "lan" };
}

/** Own one fresh test installation, including the desktop configuration and Podman label. */
export function testInstallation(parent = tmpdir()) {
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(resolve(parent), "pico test-"));
  const data = join(dir, "pico-data");
  const env = { ...process.env, XDG_CONFIG_HOME: join(dir, "config"), XDG_DATA_HOME: join(dir, "data") };
  delete env.PICO_DATA_DIR;
  const cleanup = async (app) => {
    await app?.close();
    const owner = createHash("sha256").update(data).digest("hex").slice(0, 12);
    const podman = (...args) => execFileSync("podman", args, { encoding: "utf8", timeout: 30000, env }).trim();
    const rows = JSON.parse(podman("ps", "-a", "--no-trunc", "--filter", "label=pico.root=" + owner, "--format", "json") || "[]");
    for (const row of rows.sort((a, b) => Number(!!a.Labels["pico.network-for"]) - Number(!!b.Labels["pico.network-for"]))) {
      if (row.Labels["pico.root"] !== owner) throw new Error("Unexpected container owner");
      podman("rm", "-f", "-t", "1", row.Id);
    }
    // Rootless layers belong to subordinate UIDs. Podman bind-mounts the overlay
    // directory in its user namespace, so remove only its contents there.
    if (process.getuid() !== 0) {
      for (const driver of ["overlay", "vfs"]) {
        const layers = join(env.XDG_DATA_HOME, "containers/storage", driver);
        if (existsSync(layers)) podman("unshare", "find", layers, "-mindepth", "1", "-delete");
      }
    }
    rmSync(dir, { recursive: true, force: true });
  };
  return { dir, data, env, cleanup };
}

/** Prepare a data dir with a profile wired to the mock provider. */
export function prepareDataDir(dir, { mockUrl, profileName = "Personal", extraProfiles = [] } = {}) {
  if (!mockUrl || !/^https?:$/.test(new URL(mockUrl).protocol)) throw new Error("Set MOCK_URL to the mock server reachable from Podman.");
  mkdirSync(dir, { mode: 0o700 }); // Refuse to touch any pre-existing installation.
  const mk = (name, folder, id, color) => {
    if (!/^[a-z0-9_-]+$/.test(folder)) throw new Error("Invalid demo profile folder");
    const p = join(dir, "profiles", folder);
    mkdirSync(join(p, "agent"), { recursive: true });
    mkdirSync(join(p, "sessions"), { recursive: true });
    writeFileSync(join(p, "profile.json"), JSON.stringify({ id, name, color, createdAt: new Date().toISOString(), version: 1 }, null, 2));
    writeFileSync(
      join(p, "agent", "models.json"),
      JSON.stringify(
        {
          providers: {
            lan: {
              baseUrl: mockUrl,
              api: "openai-completions",
              apiKey: "local",
              models: [
                {
                  id: "qwen3-coder-30b",
                  name: "Qwen3 Coder 30B (LAN)",
                  reasoning: true,
                  contextWindow: 131072,
                  maxTokens: 16384,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                },
                {
                  id: "devstral-small",
                  name: "Devstral Small (LAN)",
                  reasoning: false,
                  contextWindow: 65536,
                  maxTokens: 8192,
                  cost: { input: 0.1, output: 0.3, cacheRead: 0, cacheWrite: 0 },
                },
              ],
            },
          },
        },
        null,
        2,
      ),
    );
    writeFileSync(
      join(p, "agent", "settings.json"),
      JSON.stringify({ defaultProvider: "lan", defaultModel: "qwen3-coder-30b", defaultThinkingLevel: "medium" }, null, 2),
    );
  };
  mk(profileName, "personal", "p1personal", "#ff7a1a");
  for (const [i, x] of extraProfiles.entries()) mk(x, x.toLowerCase(), `p${i + 2}${x.toLowerCase()}`.slice(0, 12), ["#3b82f6", "#22c55e"][i % 2]);
  writeFileSync(join(dir, "app.json"), JSON.stringify({ activeProfileId: "p1personal", window: { width: 1440, height: 900 } }, null, 2));
}

export async function launch({ data, env, dir }, appImage, switches = []) {
  const executablePath = appImage ? join(dir, "pico.AppImage") : undefined;
  if (executablePath) copyFileSync(appImage, executablePath);
  const started = performance.now();
  const app = await electron.launch({
    executablePath,
    args: [...(executablePath ? (process.getuid() === 0 ? ["--no-sandbox"] : []) : [join(root, "out/main/index.js"), "--no-sandbox"]), ...switches],
    cwd: root,
    env: { ...env, PICO_DATA_DIR: data },
    timeout: 60_000,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForSelector(".app", { timeout: 60_000 });
  return { app, page, started };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A proof compares one named assertion. Never confuse setup failures with the bug.
export function checkBehavior(id, actual, expected) {
  const passed = isDeepStrictEqual(actual, expected);
  console.log("PICO_ASSERT", id, passed ? "pass" : "fail");
  if (!passed) console.log(id, "expected", JSON.stringify(expected), "observed", JSON.stringify(actual));
  assert.deepStrictEqual(actual, expected, id);
}

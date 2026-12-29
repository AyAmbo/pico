import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ImageService } from "../../src/main/container/image";
import { Podman } from "../../src/main/container/podman";
import { ensureCredentials } from "../../src/main/pi/credentials";
import { PiRuntime } from "../../src/main/pi/runtime";
import { Sandbox } from "../../src/main/pi/sandbox";

it("keeps registry extensions manageable after moving the profile and changing the store", () => {
  const root = mkdtempSync(join(tmpdir(), "pico moved profile-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "package"));
  writeFileSync(join(root, "package/package.json"), JSON.stringify({ name: "fixture-dep", version: "1.0.0" }));
  execFileSync("tar", ["-czf", "fixture.tgz", "package"], { cwd: root });
  const run = (folder: string, action: string, pkg: string) =>
    execFileSync(resolve("resources/helper/installer/npm"), [action, pkg, "--prefix", join(root, folder), "--no-audit", "--legacy-peer-deps", "--no-fund"], {
      cwd: root,
      env: {
        HOME: root,
        PATH: resolve("resources/installer") + ":/usr/bin:/bin",
        PNPM_CONFIG_OFFLINE: "true",
        PNPM_CONFIG_STORE_DIR: join(root, "store-" + folder),
        PNPM_CONFIG_NODE_LINKER: "hoisted",
        PNPM_CONFIG_PACKAGE_IMPORT_METHOD: "copy",
      },
    });
  mkdirSync(join(root, "first"));
  writeFileSync(join(root, "first/package.json"), '{"name":"pi-extensions","private":true}');
  run("first", "install", join(root, "fixture.tgz"));
  renameSync(join(root, "first"), join(root, "second"));
  expect(lstatSync(join(root, "second/node_modules/fixture-dep")).isDirectory()).toBe(true);
  run("second", "uninstall", "fixture-dep");
  expect(existsSync(join(root, "second/node_modules/fixture-dep"))).toBe(false);
});

// Exercise pi's own command selection with a local Git remote and a tarball dependency.
// This must work offline even when there is no npm on PATH.
it.each(["container", "host"])("installs Git extensions without lifecycle scripts in %s mode", async (mode) => {
  const root = mkdtempSync(join(tmpdir(), "pico extensions-"));
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  const resourcesDir = resolve("resources");
  const runtime = new PiRuntime({
    runtimeDir: join(root, "runtime"),
    binDir: join(root, "bin"),
    resourcesDir,
    execPath: process.execPath,
    customPiPath: () => null,
  });
  runtime.writeShims();
  await runtime.seedIfNeeded();
  const profile = join(root, "profile");
  ensureCredentials(profile);
  const agent = join(profile, "agent");
  const repo = join(agent, "fixture");
  mkdirSync(join(repo, "package"), { recursive: true });
  writeFileSync(join(repo, "package/package.json"), JSON.stringify({ name: "fixture-dep", version: "1.0.0" }));
  execFileSync("tar", ["-czf", "dep.tgz", "package"], { cwd: repo });
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({
      name: "test-extension",
      version: "1.0.0",
      dependencies: { "fixture-dep": "file:./dep.tgz" },
      scripts: { postinstall: "touch unexpected-script" },
      pi: { extensions: ["./ext.js"] },
    }),
  );
  writeFileSync(join(repo, "ext.js"), "export default function activate() {}");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("add", "package.json", "ext.js", "dep.tgz");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "fixture");

  const host = mode === "host";
  const podman = new Podman();
  if (host) vi.spyOn(podman, "info").mockResolvedValue({ available: false });
  const sandbox = new Sandbox(
    podman,
    new ImageService(podman, join(resourcesDir, "container")),
    runtime,
    resourcesDir,
    () => host,
    async () => "none",
    () => {},
    root,
  );
  const source = "https://example.invalid/test/fixture.git";
  const env = {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${host ? repo : "/pico/agent/fixture"}.insteadOf`,
    GIT_CONFIG_VALUE_0: source,
    GIT_ALLOW_PROTOCOL: "file",
    PNPM_CONFIG_OFFLINE: "true",
  };
  if (host) for (const [key, value] of Object.entries({ ...env, HOME: root })) vi.stubEnv(key, value);
  const run = async (command: string) => {
    const result = await sandbox.pi(profile, [command, source], { writableAgent: true, cwdAgent: true, env });
    expect(result.code, result.stderr + result.stdout).toBe(0);
  };
  await run("install");
  const installed = join(agent, "git/example.invalid/test/fixture");
  expect(lstatSync(join(installed, "node_modules/fixture-dep")).isDirectory()).toBe(true);
  expect(existsSync(join(installed, "unexpected-script"))).toBe(false);
  await run("remove");
  expect(existsSync(installed)).toBe(false);
});

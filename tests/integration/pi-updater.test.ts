import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { ImageService } from "../../src/main/container/image";
import { Podman } from "../../src/main/container/podman";
import { PiRuntime } from "../../src/main/pi/runtime";
import { PiUpdater } from "../../src/main/pi/updater";

// Exercise real Podman mounts, network namespaces and cleanup without requesting anything from npm.
const checks = `
const assert = require("node:assert/strict");
const fs = require("node:fs");
assert.equal(process.cwd(), "/install");
assert.equal(process.env.HOME, "/tmp");
assert.equal(process.env.HTTPS_PROXY, undefined);
assert.equal(process.env.NPM_TOKEN, undefined);
assert.equal(fs.existsSync("/pico/agent"), false);
assert.equal(fs.existsSync("/pico/runtime"), false);
assert.equal(fs.existsSync("/pico/session"), false);
assert.match(fs.readFileSync("/proc/self/status", "utf8"), /CapEff:\\s+0+\\n/);
assert.match(fs.readFileSync("/proc/self/status", "utf8"), /NoNewPrivs:\\s+1/);
assert.throws(() => fs.writeFileSync("/etc/pico-test", "x"));
`;

const verify = `${checks}
assert.equal(fs.existsSync("/opt/pico-npm"), false);
assert.throws(() => fs.writeFileSync("/install/extra", "x"));
assert.deepEqual(fs.readdirSync("/sys/class/net"), ["lo"]);
assert.equal(process.argv[2], "--version");
console.log("2.0.0");
`;

const installer = `${checks}
assert.ok(fs.readdirSync("/sys/class/net").some(name => name !== "lo"));
assert.throws(() => fs.writeFileSync("/opt/pico-npm/extra", "x"));
assert.ok(process.argv.includes("--ignore-scripts"));
assert.deepEqual(fs.readdirSync("/install"), ["package.json"]);
const name = "@earendil-works/pi-coding-agent";
const version = process.argv.at(-1).split("@").pop();
const path = "/install/node_modules/" + name;
fs.mkdirSync(path, { recursive: true });
fs.writeFileSync(path + "/package.json", JSON.stringify({name, version, bin: {pi:"cli.js"}}));
fs.writeFileSync(path + "/cli.js", ${JSON.stringify(verify)});
`;

it("installs from scratch in Podman, verifies offline and retains the working version on failure", async () => {
  const podman = new Podman();
  const image = new ImageService(podman, resolve("resources/container"));
  if (!(await image.ready())) {
    const built = await image.build("slirp4netns", () => {});
    expect(built.ok, built.log).toBe(true);
  }
  const root = mkdtempSync(join(tmpdir(), "pico updater-"));
  const runtime = new PiRuntime({
    runtimeDir: join(root, "runtime"),
    binDir: join(root, "bin"),
    resourcesDir: root,
    execPath: process.execPath,
    customPiPath: () => null,
  });
  const updater = new PiUpdater(
    runtime,
    podman,
    async () => image.tag(),
    () => "slirp4netns",
  );
  const bin = join(root, "npm", "bin");
  try {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "npm-cli.js"), installer);
    vi.stubEnv("HTTPS_PROXY", "http://example.invalid");
    vi.stubEnv("NPM_TOKEN", "test-token");
    await updater.install("2.0.0", () => {});
    expect(runtime.activeVersion()).toBe("2.0.0");
    await expect(updater.install("2.0.1", () => {})).rejects.toThrow("did not report version");
    expect(runtime.activeVersion()).toBe("2.0.0");
    expect(readdirSync(runtime.versionsDir)).toEqual(["2.0.0"]);

    // Close pico with the installer still running.
    writeFileSync(join(bin, "npm-cli.js"), 'console.log("installer-ready"); setTimeout(() => {}, 30_000)');
    const progress = vi.fn();
    const job = updater.install("2.0.2", progress).catch((err: Error) => err);
    await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(expect.stringContaining("installer-ready")), { timeout: 15_000 });
    await updater.shutdown();
    expect(await job).toBeInstanceOf(Error);
    expect(runtime.activeVersion()).toBe("2.0.0");
    expect(readdirSync(runtime.versionsDir)).toEqual(["2.0.0"]);
  } finally {
    vi.unstubAllEnvs();
    await updater.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});

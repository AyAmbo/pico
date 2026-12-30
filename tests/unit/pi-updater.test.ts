import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { Podman } from "../../src/main/container/podman";
import { PI_PACKAGE, PiRuntime } from "../../src/main/pi/runtime";
import { PiUpdater } from "../../src/main/pi/updater";

const success = { code: 0, stdout: "", stderr: "", timedOut: false };
const quiet = () => {};

function writePackage(dir: string, version: string) {
  const pkg = join(dir, "node_modules", PI_PACKAGE);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: PI_PACKAGE, version, bin: { pi: "cli.js" } }));
  writeFileSync(join(pkg, "cli.js"), "console.log('test')");
  mkdirSync(join(pkg, "dist/extensions"), { recursive: true });
  for (const file of ["dist/index.js", "dist/extensions/index.js"]) writeFileSync(join(pkg, file), "export {}");
  return pkg;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "pico update test-"));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const bin = join(root, "resources", "installer");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "pnpm"), "");
  const runtime = new PiRuntime({
    runtimeDir: join(root, "runtime"),
    binDir: join(root, "bin"),
    resourcesDir: join(root, "resources"),
    execPath: process.execPath,
    customPiPath: () => null,
  });
  const podman = new Podman();
  const info = vi.spyOn(podman, "info").mockResolvedValue({ available: true, rootless: true });
  const image = vi.fn(async () => "localhost/pico-runtime:test");
  const updater = new PiUpdater(runtime, podman, image, () => "auto");
  const exec = vi.spyOn(podman, "exec").mockImplementation(async (args) => {
    if (args[0] === "rm") return success;
    if (args[0] !== "run") throw new Error("Unexpected Podman command");
    if (args.includes("--eval")) return { ...success, stdout: "session-ok" };
    if (args.includes("--version")) return { ...success, stdout: "2.0.0\n" };
    writePackage(stage(args), "2.0.0");
    return success;
  });
  writePackage(runtime.versionRoot("1.0.0"), "1.0.0");
  runtime.activate("1.0.0");
  const unchanged = () => {
    expect(runtime.activeVersion()).toBe("1.0.0");
    expect(readdirSync(runtime.versionsDir)).toEqual(["1.0.0"]);
    expect(updater.busy).toBe(false);
  };
  return { root, runtime, updater, info, exec, image, unchanged };
}

function stage(args: string[]) {
  return args.find((s) => s.includes(":/install:rw"))!.split(":")[0]!;
}

it("replaces the old portable npm shim without looking up a host package manager", () => {
  const { root, runtime } = fixture();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "npm"), "stale launcher");
  writeFileSync(runtime.installer(), "#!/bin/sh\necho portable-installer\n");
  chmodSync(runtime.installer(), 0o755);
  runtime.writeShims();
  expect(existsSync(join(bin, "npm"))).toBe(false);
  expect(execFileSync(join(bin, "pnpm"), ["--version"], { encoding: "utf8", env: { PATH: bin } }).trim()).toBe("portable-installer");
});

it("retries a damaged first-run archive and leaves an installed runtime alone", async () => {
  const { root, runtime, unchanged } = fixture();
  const seed = join(root, "resources", "pi-seed");
  const archive = join(seed, "2.0.0.tar");
  mkdirSync(seed);
  writeFileSync(archive, "incomplete");
  await runtime.seedIfNeeded();
  unchanged();

  rmSync(runtime.versionRoot("1.0.0"), { recursive: true });
  await expect(runtime.seedIfNeeded()).rejects.toThrow("Could not unpack pi");
  expect(runtime.installedVersions()).toEqual([]);
  expect(readdirSync(join(root, "runtime")).some((p) => p.startsWith(".pico-seed-"))).toBe(false);

  const source = join(root, "seed");
  writePackage(source, "2.0.0");
  execFileSync("tar", ["-cf", archive, "-C", source, "."]);
  await runtime.seedIfNeeded();
  expect(runtime.activeVersion()).toBe("2.0.0");
});

it("stages only the exact requested package and checks it offline before switching", async () => {
  const { runtime, updater, exec } = fixture();
  const invoke = exec.getMockImplementation()!;
  exec.mockImplementationOnce(async (args) => {
    const manifest = JSON.parse(readFileSync(join(stage(args), "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual({ [PI_PACKAGE]: "2.0.0" });
    return invoke(args);
  });
  await updater.install("2.0.0", quiet);
  expect(exec).toHaveBeenCalledTimes(3);
  const install = exec.mock.calls[0]![0];
  expect(stage(install).startsWith(runtime.versionsDir + "/")).toBe(false);
  const verify = exec.mock.calls[1]![0];
  const sdk = exec.mock.calls[2]![0];
  expect(sdk).toEqual(expect.arrayContaining(["none", "--eval", expect.stringContaining("createAgentSessionRuntime")]));
  for (const command of [install, verify, sdk]) {
    expect(command).toEqual(
      expect.arrayContaining([
        "--rm",
        "--timeout",
        "--read-only",
        "--cap-drop=ALL",
        "--memory=1g",
        "--cpus=2",
        "--security-opt=no-new-privileges",
        "--http-proxy=false",
        "--unsetenv-all",
      ]),
    );
  }
  expect(install).toEqual(
    expect.arrayContaining(["pasta", "--ignore-scripts", "--ignore-pnpmfile", "--prod", "--store-dir=/tmp/store", "--registry=https://registry.npmjs.org/"]),
  );
  expect(install.filter((arg) => arg === "-v")).toHaveLength(2);
  expect(install).toContainEqual(expect.stringContaining(":/opt/pico-pnpm:ro,"));
  expect(verify.filter((arg) => arg === "-v")).toHaveLength(1);
  expect(verify).toContainEqual(expect.stringContaining(":/install:ro,"));
  expect(verify).toEqual(expect.arrayContaining(["none", "--version"]));
  expect(runtime.activeVersion()).toBe("2.0.0");
  expect(existsSync(stage(install))).toBe(false);
  runtime.activate("1.0.0");
  expect(runtime.activeVersion()).toBe("1.0.0");
});

it("requires Podman for every new installation and keeps offline rollback available", async () => {
  const { runtime, updater, info, exec, image, unchanged } = fixture();
  info.mockResolvedValue({ available: false });
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow(/requires Podman/);
  unchanged();
  await updater.install("1.0.0", quiet);
  expect(runtime.activeVersion()).toBe("1.0.0");
  expect(image).not.toHaveBeenCalled();
  expect(exec).not.toHaveBeenCalled();
});

it("does not substitute a pnpm installation from the host if an AppImage is incomplete", async () => {
  const { runtime, updater, exec, unchanged } = fixture();
  vi.stubEnv("APPIMAGE", "pico.AppImage");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  rmSync(runtime.installer());
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("bundled pnpm installer is missing");
  expect(exec).not.toHaveBeenCalled();
  unchanged();
});

it("rejects paths, ranges and registry overrides before invoking Podman", async () => {
  const { updater, info, unchanged } = fixture();
  for (const version of ["../../1.0.0", "latest", "2.0.0 --registry=example", "^2.0.0", "1.0.0-" + "x".repeat(50)]) {
    await expect(updater.install(version, quiet)).rejects.toThrow("Invalid pi version");
  }
  expect(info).not.toHaveBeenCalled();
  unchanged();
});

it.each(["wrong version", "wrong package", "missing CLI", "escaping CLI", "symlink", "hard link", "special mode"])(
  "rejects a staged %s before running the CLI",
  async (problem) => {
    const { updater, exec, unchanged } = fixture();
    exec.mockImplementationOnce(async (args) => {
      const pkg = writePackage(stage(args), problem === "wrong version" ? "2.0.1" : "2.0.0");
      if (problem === "wrong package" || problem === "escaping CLI") {
        const name = problem === "wrong package" ? "another-package" : PI_PACKAGE;
        const bin = problem === "escaping CLI" ? "../../../package.json" : "cli.js";
        writeFileSync(join(pkg, "package.json"), JSON.stringify({ name, version: "2.0.0", bin }));
      }
      if (problem === "missing CLI") rmSync(join(pkg, "cli.js"));
      if (problem === "symlink") symlinkSync("../outside", join(pkg, "link"));
      if (problem === "hard link") linkSync(join(pkg, "cli.js"), join(pkg, "link"));
      if (problem === "special mode") writeFileSync(join(pkg, "bad"), "", { mode: 0o4755 });
      return success;
    });
    await expect(updater.install("2.0.0", quiet)).rejects.toThrow(/Unsafe file|does not match|CLI/);
    expect(exec).toHaveBeenCalledTimes(1);
    unchanged();
  },
);

it("contains failures in image setup, download, verification and activation, then allows a retry", async () => {
  const { updater, runtime, exec, image, unchanged } = fixture();
  image.mockRejectedValueOnce(new Error("image unavailable"));
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("image unavailable");
  unchanged();
  exec.mockResolvedValueOnce({ ...success, code: 1, stderr: "ERR_PNPM_NO_MATURE_MATCHING_VERSION" });
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("24 hours");
  unchanged();
  exec.mockResolvedValueOnce({ ...success, code: 1, stdout: "ERR_PNPM_NO_MATCHING_VERSION" });
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("unavailable from npm");
  unchanged();
  exec
    .mockImplementationOnce(async (args) => {
      writePackage(stage(args), "2.0.0");
      return success;
    })
    .mockResolvedValueOnce({ ...success, stdout: "3.0.0" });
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("did not report version");
  unchanged();
  vi.spyOn(runtime, "activate").mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("disk full");
  unchanged();
  await updater.install("2.0.0", quiet);
  expect(runtime.activeVersion()).toBe("2.0.0");
});

it("limits cleanup to the timed out update attempt and refuses overlapping installs", async () => {
  const { updater, exec, unchanged } = fixture();
  exec.mockResolvedValueOnce({ ...success, code: null, timedOut: true });
  const first = updater.install("2.0.0", quiet);
  await expect(updater.install("2.0.0", quiet)).rejects.toThrow("in progress");
  await expect(first).rejects.toThrow("timed out");
  const args = exec.mock.calls[0]![0];
  const label = args[args.indexOf("--label") + 1];
  expect(label).toMatch(/^pico\.updater=[a-f0-9]{64}$/);
  expect(exec.mock.calls[1]![0]).toEqual(["rm", "--force", "--time=1", "--ignore", "--filter", `label=${label}`]);
  unchanged();
});

it("keeps live sessions and a previous selection older than the three newest versions", async () => {
  const { updater, runtime } = fixture();
  runtime.mountSpec();
  for (const v of ["1.1.0", "1.2.0", "1.3.0", "1.4.0", "1.5.0"]) writePackage(runtime.versionRoot(v), v);
  runtime.activate("1.1.0");
  await updater.install("2.0.0", quiet);
  expect(runtime.installedVersions()).toEqual(["2.0.0", "1.5.0", "1.4.0", "1.1.0", "1.0.0"]);
});

it("switches the managed pi command without replacing a template session's mount", async () => {
  const { runtime, updater } = fixture();
  const first = runtime.mountSpec(true)!;
  expect(runtime.mountSpec()!.hostRoot).toBe(runtime.versionRoot("1.0.0"));
  await updater.install("2.0.0", quiet);
  const second = runtime.mountSpec(true)!;
  expect(second.hostRoot).toBe(first.hostRoot);
  expect(join(first.hostRoot, first.packageRel)).toBe(runtime.packageDirFor("1.0.0"));
  expect(join(second.hostRoot, second.packageRel)).toBe(runtime.packageDirFor("2.0.0"));
});

it("cleans only interrupted update work folders on startup", async () => {
  const { runtime, updater, exec } = fixture();
  const stale = mkdtempSync(join(runtime.versionsDir, ".pico-update-"));
  const newer = mkdtempSync(join(runtime.versionsDir, "..", ".pico-update-"));
  const other = join(runtime.versionsDir, ".pico-update-other");
  mkdirSync(other);
  await updater.cleanInterrupted();
  expect(exec).toHaveBeenCalledTimes(2);
  expect(exec.mock.calls[0]![0]).toContainEqual(expect.stringMatching(/^label=pico\.updater=/));
  expect(existsSync(stale)).toBe(false);
  expect(existsSync(newer)).toBe(false);
  expect(existsSync(other)).toBe(true);
  expect(runtime.activeVersion()).toBe("1.0.0");
});

it("repairs a manifest-only version without losing the previous runtime", async () => {
  const { runtime, updater } = fixture();
  writePackage(runtime.versionRoot("2.0.0"), "2.0.0");
  rmSync(join(runtime.packageDirFor("2.0.0"), "dist"), { recursive: true });
  expect(runtime.installedVersions()).toEqual(["1.0.0"]);
  await updater.install("2.0.0", quiet);
  expect(runtime.activeVersion()).toBe("2.0.0");
  expect(runtime.installedVersions()).toContain("1.0.0");
});

// Direct AppImage timing. No Playwright debugger or window automation in
// the measured process. Each launch owns a disposable, idle installation.
import { spawn } from "node:child_process";
import { copyFileSync, readFileSync, existsSync } from "node:fs";
import { once } from "node:events";
import { join } from "node:path";
import { prepareDataDir, sleep, testInstallation } from "../e2e/harness.mjs";
import { compareTrials, desktopFlags } from "./timing.mjs";

async function trial(image) {
  const test = testInstallation();
  const executable = join(test.dir, "pico.AppImage");
  const file = join(test.data, "logs", "pico.log");
  const lines = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n") : []);
  async function measure() {
    const skip = lines().length - 1;
    const start = Date.now();
    const child = spawn(executable, desktopFlags, { cwd: test.dir, env: test.env, stdio: "ignore" });
    const exited = once(child, "exit");
    try {
      while (Date.now() - start < 60000 && child.exitCode === null && !child.signalCode) {
        const log = lines().slice(Math.max(0, skip));
        const get = (label) => log.find((line) => line.includes("[window] " + label));
        const shown = get("Window shown"),
          ready = get("Interface ready");
        if (shown && ready) {
          const wall = (line) => Date.parse(line.split(" ")[0]) - start;
          const elapsed = JSON.parse(ready.slice(ready.indexOf("{"))).elapsedMs;
          return { launcher: wall(ready) - elapsed, shown: wall(shown), ready: wall(ready), electron: elapsed };
        }
        await sleep(20);
      }
      throw new Error("Missing startup events");
    } finally {
      child.kill("SIGTERM");
      await exited;
    }
  }
  try {
    copyFileSync(image, executable);
    prepareDataDir(test.data, { mockUrl: "http://127.0.0.1:1/v1" });
    const first = await measure();
    const reopen = await measure();
    return { first, reopen };
  } finally {
    await test.cleanup();
  }
}
await compareTrials(trial);

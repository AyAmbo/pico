import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { launch } from "../e2e/harness.mjs";

const software = process.env.PICO_BENCH_SOFTWARE === "1";

export const desktopFlags = software ? ["--disable-gpu"] : [];

export function openDesktop(test, image) {
  return launch(test, image, desktopFlags);
}

export async function graphics(app, page) {
  const { info } = await page.evaluate(() => window.pico.invoke("app:state"));
  assert.equal(info.accelerationAtLaunch, !software);
  const status = await app.evaluate(({ app }) => {
    const { gpu_compositing, rasterization } = app.getGPUFeatureStatus();
    return { enabled: app.isHardwareAccelerationEnabled(), gpu_compositing, rasterization };
  });
  if (software) {
    assert.equal(status.enabled, false);
    assert.ok(![status.gpu_compositing, status.rasterization].some((v) => v?.startsWith("enabled")));
  }
  return { ...status, requested: !software };
}

// Keep the display, workload and host identical. Swap the order between runs.
export async function compareTrials(trial) {
  const [previous, candidate, output] = process.argv.slice(2);
  if (!previous) throw Error("Supply an AppImage to measure.");
  const samples = { previous: [], candidate: [] };
  for (let i = 0; i < (candidate ? 3 : 1); i++) {
    const order = candidate ? ["previous", "candidate"] : ["previous"];
    for (const name of i % 2 ? order.reverse() : order) {
      const row = await trial(name === "previous" ? previous : candidate);
      samples[name].push(row);
      console.log(name, i + 1, JSON.stringify(row));
      if (output) writeFileSync(output, JSON.stringify(samples, null, 2));
    }
  }
}

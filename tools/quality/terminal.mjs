// The first Terminal switch can have a different cost once the UI has been
// idle for a few frames. Keep one pi driver for the cold and warm visits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { prepareDataDir, sleep, testInstallation } from "../e2e/harness.mjs";
import { compareTrials, graphics, openDesktop } from "./timing.mjs";

async function trial(image) {
  const test = testInstallation();
  let app;
  try {
    prepareDataDir(test.data, { mockUrl: "http://127.0.0.1:1/v1" });
    const first = await openDesktop(test, image);
    app = first.app;
    const { page } = first;
    const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
    const measured = { graphics: await graphics(app, page), visits: [] };
    const { id: sessionId } = await call("sessions:create", { title: "Switching" });
    await page.locator('[data-session="' + sessionId + '"] .s-open').evaluate((e) => e.click());
    const chat = page.locator(".composer textarea").first();
    await chat.waitFor();
    await call("policy:rescan");
    await call("session:start", { sessionId });
    const select = (name) =>
      page
        .locator(".segmented button")
        .filter({ hasText: name })
        .evaluate((e) => e.click());
    const paint = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    for (let i = 0; i < 4; i++) {
      await sleep(175);
      const start = performance.now();
      await select("Terminal");
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.trim());
      await paint();
      measured.visits.push(Math.round(performance.now() - start));
      await select("Chat");
      await chat.waitFor();
      await paint();
    }
    const starts = readFileSync(join(test.data, "logs", "pico.log"), "utf8")
      .split("\n")
      .filter((l) => l.includes("start shared pi session")).length;
    assert.equal(starts, 1);
    await call("session:stop", { sessionId });
    return measured;
  } finally {
    await test.cleanup(app);
  }
}
await compareTrials(trial);

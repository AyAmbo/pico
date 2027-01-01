// Fixed 2,400-turn chat. Include image bytes on disk and verify a very old
// result by decoding it after a jump, well outside the first visible page.
import assert from "node:assert/strict";
import { closeSync, openSync, readFileSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { prepareDataDir, testInstallation } from "../e2e/harness.mjs";
import { longChat } from "../fixtures/long-chat.mjs";
import { compareTrials, graphics, openDesktop } from "./timing.mjs";

async function trial(image) {
  const test = testInstallation();
  let app;
  try {
    prepareDataDir(test.data, { mockUrl: "http://127.0.0.1:1/v1" });
    const desktop = await openDesktop(test, image);
    app = desktop.app;
    const { page } = desktop;
    const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
    const measured = { graphics: await graphics(app, page) };
    const { id } = await call("sessions:create", { title: "Long history" });
    const { id: other } = await call("sessions:create", { title: "Control" });
    const png = readFileSync("docs/screenshots/sidebar-states.png").toString("base64");
    const file = join(test.data, "profiles/personal/sessions", id, "pi/history.jsonl");
    const history = longChat(id, 2400);
    const fd = openSync(file, "wx");
    let count = 0;
    try {
      for (const row of history) {
        const tool = row.message?.toolCallId;
        if (tool?.endsWith("_1") && Number(tool.slice(1, -2)) % 6 === 1) {
          count++;
          row.message.content = [{ type: "image", mimeType: "image/png", data: png }];
          row.message.details = { screenshot: png };
        }
        writeSync(fd, JSON.stringify(row) + "\n");
      }
    } finally {
      closeSync(fd);
    }
    assert.equal(count, 400);
    measured.bytes = statSync(file).size;
    const timed = async (name, sid, target) => {
      const result = await page.evaluate(
        async ({ sid, target }) => {
          const start = performance.now();
          let last = start,
            gap = 0;
          document.querySelector('[data-session="' + sid + '"] .s-open').click();
          const frame = () => new Promise(requestAnimationFrame);
          while (!document.querySelector(".chat-scroll")?.textContent.includes(target)) {
            if (performance.now() - start > 20000) throw Error("Missing " + target);
            await frame();
            const now = performance.now();
            gap = Math.max(now - last, gap);
            last = now;
          }
          await frame();
          await frame();
          return [Math.round(performance.now() - start), Math.round(gap)];
        },
        { sid, target },
      );
      measured[name] = result[0];
      measured[name + "FrameGap"] = result[1];
    };
    await page.locator('[data-session="' + id + '"] .s-open').waitFor();
    await timed("open", id, "Module 2400");
    measured.nodes = await page.locator(".chat-scroll *").count();
    measured.workingSetMiB = await app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((s, m) => s + m.memory.workingSetSize, 0) / 1024));
    const jump = async (n) => {
      await page.getByLabel("Jump to prompt", { exact: true }).click();
      await page.locator(".prompt-search").fill("Inspect module " + n);
      const target = "Inspect module " + n;
      const button = page.locator(".prompt-list").getByRole("button", { name: target, exact: true });
      const prompt = page.getByText(target, { exact: true }).first();
      const start = performance.now();
      await button.click();
      await page.locator(".chat-scroll").getByText(target, { exact: true }).first().waitFor();
      measured["jump" + n] = Math.round(performance.now() - start);
      assert.ok(
        await prompt.evaluate((e) => {
          const r = e.closest(".chat-scroll").getBoundingClientRect();
          const top = e.getBoundingClientRect().top;
          return top >= r.top - 2 && top < r.bottom;
        }),
      );
    };
    await jump(103);
    const early = history.find((e) => e.message?.content === "Inspect module 103");
    const group = page.locator("[data-row='fold-" + early.id + "'] button");
    await group.click();
    const thought = page.locator(".thinking-head").first();
    await thought.click();
    await page.locator(".tool-head").first().click();
    const thumb = page.getByRole("button", { name: "Enlarge tool output" }).first().locator("img");
    await thumb.evaluate((img) => img.decode());
    assert.equal((await thumb.getAttribute("src")) === "data:image/png;base64," + png, true);
    await page.locator('[data-session="' + other + '"] .s-open').click();
    await page.locator(".chat-empty").waitFor();
    await timed("return", id, "Inspect module 103");
    assert.equal(await group.getAttribute("aria-expanded"), "true");
    assert.equal(await thought.getAttribute("aria-expanded"), "true");
    await jump(2400);
    assert.ok((await call("sessions:list")).every((s) => s.driver === "none"));
    return measured;
  } finally {
    await test.cleanup(app);
  }
}
await compareTrials(trial);

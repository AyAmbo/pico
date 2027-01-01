import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation } from "../e2e/harness.mjs";
import { longChat } from "../fixtures/long-chat.mjs";

import { layouts, screens } from "./measurements.mjs";

function seed(data) {
  // No running agents or model traffic during timing or captures.
  prepareDataDir(data, { mockUrl: "http://127.0.0.1:1/v1" });
  for (const [id, title] of [
    ["timeline", "Release review"],
    ["notes", "Design notes"],
  ]) {
    const dir = join(data, "profiles/personal/sessions", id);
    mkdirSync(join(dir, "pi"), { recursive: true });
    const timestamp = "2026-01-02T03:04:05.000Z";
    writeFileSync(
      join(dir, "session.json"),
      JSON.stringify({ id, title, runtime: "container", archived: false, pinned: id === "timeline", createdAt: timestamp, updatedAt: timestamp }),
    );
    if (id !== "timeline") continue;
    writeFileSync(
      join(dir, "pi/history.jsonl"),
      longChat(id)
        .map((m) => JSON.stringify(m))
        .join("\n") + "\n",
    );
    mkdirSync(join(dir, "state"), { recursive: true });
    const now = Date.now();
    const metrics = Array.from({ length: 25 }, (_, i) => {
      const start = now - (i + 1) * 60000;
      return {
        type: "assistant",
        provider: "lan",
        model: i % 2 ? "qwen3-coder-30b" : "devstral-small",
        requestStart: start,
        firstTokenAt: start + 120 + i * 7,
        endAt: start + 4000,
        messageTs: start,
        usage: { input: 400 + i * 532, output: 90 + i * 4, cacheRead: 7200 },
      };
    });
    writeFileSync(join(dir, "state/metrics.jsonl"), metrics.map((m) => JSON.stringify(m)).join("\n") + "\n");
  }
}

async function painted(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function capture(app, page, folder) {
  mkdirSync(folder, { recursive: true });
  await page.addStyleTag({ content: "* {transition: none !important; animation: none !important; caret-color: transparent !important;}" });
  // Wait for the variable setup check outside the timed trials.
  await page.locator(".sb-new .grow:enabled").first().waitFor();
  for (const screen of screens) {
    if (screen === "metrics") {
      await page.locator('.s-tabs [aria-label="Metrics"]').click();
      await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
    }
    if (screen === "settings") {
      await page.keyboard.press("Control+,");
      await page.locator(".settings-nav").getByRole("button", { name: "Sessions", exact: true }).click();
      await page.getByLabel("Keep awake during turns").waitFor();
    }
    if (screen === "session-options") {
      // Older versions had cleanup immediately after the power options.
      const summary = page.locator(".compaction-settings summary");
      if (await summary.count()) {
        await summary.focus();
        await page.keyboard.press("Enter");
        await page.getByLabel("Reserved tokens").waitFor();
      }
    }
    for (const { theme, width, height, uiScale } of layouts) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
      await page.evaluate((settings) => window.pico.invoke("app:setSettings", settings), { theme, uiScale, sidebarCollapsed: uiScale > 1 });
      await page.waitForFunction(([theme, w]) => document.documentElement.dataset.theme === theme && Math.abs(innerWidth - w) <= 1, [theme, width / uiScale]);
      await painted(page);
      if (screen === "metrics")
        await page
          .locator(".table-wrap")
          .first()
          .evaluate((e) => e.closest(".card").scrollIntoView({ block: "center" }));
      if (screen === "session-options") {
        await page.getByLabel("Keep awake during turns").evaluate((el) => el.closest(".card").nextElementSibling.scrollIntoView({ block: "start" }));
      }
      await page.mouse.move(1, 1);
      await painted(page);
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(folder, screen + "-" + theme + "-" + uiScale * 100 + ".png"), Buffer.from(png, "base64"));
    }
    await page.evaluate(() => window.pico.invoke("app:setSettings", { uiScale: 1, sidebarCollapsed: false }));
    await page.waitForFunction(() => innerWidth > 1000);
  }
}

export async function desktopTrial(image, folder) {
  const installation = testInstallation();
  let app;
  try {
    seed(installation.data);
    const launched = await launch(installation, image);
    app = launched.app;
    const { page, started } = launched;
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    const row = (id) => page.locator('[data-session="' + id + '"] .s-open');
    await row("timeline").waitFor();
    await painted(page);
    const startupMs = Math.round(performance.now() - started);
    const open = async (id) => {
      const start = performance.now();
      await row(id).evaluate((el) => el.click());
      if (id === "timeline") await page.getByText("Module 300", { exact: true }).last().waitFor();
      else await page.locator(".chat-empty").waitFor();
      await painted(page);
      return Math.round(performance.now() - start);
    };
    const historyMs = await open("timeline");
    const switchMs = await open("notes");
    const returnMs = await open("timeline");
    const chatNodes = await page.locator(".chat-scroll *").count();
    assert.ok(chatNodes > 0 && chatNodes < 3000, "Unexpected long chat size");
    const workingSetMiB = await app.evaluate(({ app }) => Math.round(app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024));
    assert.ok(workingSetMiB > 0, "No process memory measurement");
    if (folder) await capture(app, page, folder);
    assert.ok(await page.evaluate(async () => (await window.pico.invoke("sessions:list")).every((s) => s.driver === "none")));
    assert.deepEqual(errors, []);
    return { startupMs, historyMs, switchMs, returnMs, workingSetMiB, chatNodes };
  } finally {
    await installation.cleanup(app);
  }
}

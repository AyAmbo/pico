// A larger, synthetic profile. Compare the same interactions across two builds
// without opening any real provider, reading user data or testing network speed.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareTrials, graphics, openDesktop } from "./timing.mjs";
import { prepareDataDir, testInstallation } from "../e2e/harness.mjs";
import { longChat } from "../fixtures/long-chat.mjs";

function seed(data) {
  prepareDataDir(data, { mockUrl: "http://127.0.0.1:1/v1" });
  const now = Date.now();
  for (let n = 0; n < 25; n++) {
    const id = "case" + n;
    const dir = join(data, "profiles/personal/sessions", id);
    const date = new Date(now - n * 60000).toISOString();
    mkdirSync(join(dir, "state"), { recursive: true });
    mkdirSync(join(dir, "pi"));
    writeFileSync(
      join(dir, "session.json"),
      JSON.stringify({ id, title: "Scenario " + n, runtime: "container", archived: false, pinned: n === 0, createdAt: date, updatedAt: date }),
    );
    if (!n) {
      mkdirSync(join(dir, "workspace"));
      for (let file = 0; file < 100; file++) writeFileSync(join(dir, "workspace", `note-${file}.txt`), "Workspace fixture " + file);
      writeFileSync(
        join(dir, "pi/history.jsonl"),
        longChat(id)
          .map((m) => JSON.stringify(m))
          .join("\n") + "\n",
      );
    }
    const rows = [];
    for (let i = 0; i < 800; i++) {
      const requestStart = now - (i + 1) * 360000 - n * 5000;
      const input = 500 + ((i * 907 + n * 443) % 120000);
      rows.push({
        type: "assistant",
        provider: "lan",
        model: n % 2 ? "devstral-small" : "qwen3-coder-30b",
        requestStart,
        firstTokenAt: requestStart + 150 + Math.round(input / (5 + (n % 7))),
        endAt: requestStart + 30000,
        messageTs: requestStart,
        usage: { input, output: 200, cacheRead: 4500, cost: { total: 0.01 } },
      });
      rows.push({ type: "tool", toolName: "read", at: requestStart + 30000, durationMs: 24, isError: false });
    }
    writeFileSync(join(dir, "state/metrics.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
}

async function trial(image) {
  const test = testInstallation();
  let app;
  const measured = {};
  try {
    seed(test.data);
    const logLines = () => readFileSync(join(test.data, "logs", "pico.log"), "utf8").split("\n");
    const first = await openDesktop(test, image);
    app = first.app;
    await first.page.locator('[data-session="case0"]').waitFor();
    await first.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    measured.firstLaunch = Math.round(performance.now() - first.started);
    await app.close();
    const previousLines = logLines().length - 1;
    const next = await openDesktop(test, image);
    app = next.app;
    const { page, started } = next;
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const paint = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const time = async (name, fn) => {
      const start = performance.now();
      await fn();
      await paint();
      measured[name] = Math.round(performance.now() - start);
    };
    const click = (locator) => locator.evaluate((el) => el.click());
    const rowId = (id) => page.locator('[data-session="' + id + '"] .s-open');
    const row = (n) => rowId("case" + n);
    const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
    await row(0).waitFor();
    await paint();
    measured.reopen = Math.round(performance.now() - started);
    measured.graphics = await graphics(app, page);
    const navigation = await page.evaluate(() => ({
      load: Math.round(performance.getEntriesByType("navigation")[0].domContentLoadedEventEnd),
      paint: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0),
    }));
    measured.rendererLoad = navigation.load;
    measured.rendererPaint = navigation.paint;
    await time("openChat", async () => {
      await click(row(0));
      await page.getByText("Module 300", { exact: true }).last().waitFor();
    });
    await time("modelPicker", async () => {
      await click(page.locator(".model-pill"));
      await page.getByRole("menuitem", { name: /lan\/devstral-small/ }).waitFor();
    });
    await time("modelChange", async () => {
      await click(page.getByRole("menuitem", { name: /lan\/devstral-small/ }));
      await page.locator(".model-pill").filter({ hasText: "Devstral" }).waitFor();
    });
    await time("switchSession", async () => {
      await click(row(1));
      await page.locator(".chat-empty").waitFor();
    });
    // Record display stalls separately from total time, which includes
    // waiting for disk, IPC and the automation harness.
    await page.evaluate(() => {
      window.picoSlowFrame = new Promise((resolve) => {
        let last = performance.now(),
          longest = 0;
        function tick() {
          const now = performance.now();
          longest = Math.max(longest, now - last);
          last = now;
          if (document.querySelector(".model-comparison tbody tr")) resolve(Math.round(longest));
          else requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
    });
    await time("profileMetrics", async () => {
      await click(page.locator('.sidebar [aria-label="Metrics"]'));
      await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
    });
    assert.equal(await page.locator(".model-comparison tbody tr").count(), 2);
    measured.metricsFrameGap = await page.evaluate(() => window.picoSlowFrame);
    measured.metricsWorkingSetMiB = await app.evaluate(({ app }) =>
      Math.round(app.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) / 1024),
    );
    measured.chartElements = await page.locator(".metrics-charts *").count();
    await time("readSpeed", async () => {
      await click(page.getByRole("radio", { name: "Read", exact: true }));
      await page.getByRole("heading", { name: "Read speed per answer" }).waitFor();
    });
    await time("returnChat", async () => {
      await click(row(0));
      await page.getByText("Module 300", { exact: true }).last().waitFor();
    });
    await time("repeatMetrics", async () => {
      await click(page.locator('.sidebar [aria-label="Metrics"]'));
      await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
    });
    await click(row(0));
    await page.getByText("Module 300", { exact: true }).last().waitFor();
    // A repeat query without React or painting separates request cost from
    // drawing the charts. Count raw rows crossing IPC on older builds.
    measured.metricsRoundTrip = await page.evaluate(async () => {
      const start = performance.now();
      const reply = await window.pico.invoke("metrics:query", { sinceMs: Date.now() - 30 * 86400000 });
      return { ms: Math.round(performance.now() - start), rawRows: reply.records?.length ?? 0, count: reply.count ?? reply.records.length };
    });
    assert.equal(measured.metricsRoundTrip.count, 40000);
    const tab = (name) => click(page.locator(".s-tabs").getByRole("button", { name, exact: true }));
    await time("files", async () => {
      await tab("Files");
      await page.locator(".file-row").filter({ hasText: "note-99.txt" }).waitFor();
    });
    await time("access", async () => {
      await tab("Access");
      await page.getByRole("heading", { name: "Folder access", exact: true }).waitFor();
    });
    await time("permissions", async () => {
      await tab("Permissions");
      await page.locator(".perm-row").first().waitFor();
    });
    assert.ok((await call("sessions:list")).every((s) => s.driver === "none"));
    const { id: sessionId } = await call("sessions:create", { title: "MCP timing" });
    await click(rowId(sessionId));
    await page.locator(".composer textarea").first().waitFor();
    await call("policy:rescan");
    const sessionStarted = Date.now();
    await time("startPi", () => call("session:start", { sessionId }));
    const starts = () => logLines().filter((line) => line.includes("start shared pi session"));
    // The main process logs the launch just before spawning the pi driver.
    const spawned = Date.parse(starts().at(-1)?.split(" ")[0]);
    if (Number.isFinite(spawned)) {
      measured.beforeDriver = spawned - sessionStarted;
      measured.driverReady = Date.now() - spawned;
    }
    const shown = logLines()
      .slice(previousLines)
      .find((line) => line.includes("Window shown"));
    if (shown) measured.windowShown = JSON.parse(shown.slice(shown.indexOf("{"))).elapsedMs;
    const line = logLines()
      .slice(previousLines)
      .find((l) => l.includes("Interface ready"));
    if (line) measured.interfaceReady = JSON.parse(line.slice(line.indexOf("{"))).elapsedMs;
    const timings = logLines().find((l) => l.includes("Session startup {"));
    if (timings) measured.startPhases = JSON.parse(timings.slice(timings.indexOf("{")));
    const count = starts().length;
    assert.ok(count > 0);
    const selectView = (name) => click(page.locator(".segmented button").filter({ hasText: name }));
    await time("terminal", async () => {
      await selectView("Terminal");
      await page.waitForFunction(() => document.querySelector(".xterm-rows")?.textContent?.trim());
    });
    await time("backToChat", async () => {
      await selectView("Chat");
      await page.locator(".composer textarea").first().waitFor();
    });
    assert.equal(starts().length, count, "view switch restarted pi");
    await time("inactiveServers", async () => {
      for (const name of ["one", "two"])
        await call("mcp:change", {
          profileId: "p1personal",
          action: { type: "import", json: JSON.stringify({ mcpServers: { [name]: { command: "node" } } }) },
        });
    });
    measured.extraStarts = starts().length - count;
    await time("restartPi", async () => assert.ok((await call("session:restartRuntime", { sessionId })).ok));
    await time("stopPi", () => call("session:stop", { sessionId }));
    assert.ok((await call("sessions:list")).every((s) => s.driver === "none"));
    assert.deepEqual(errors, []);
    return measured;
  } finally {
    await test.cleanup(app);
  }
}
await compareTrials(trial);

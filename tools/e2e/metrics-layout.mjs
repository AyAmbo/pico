// Exercise both metrics views with real, on-disk records. No model requests are sent.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const dir = join(installation.data, "profiles/personal/sessions/metricsdemo");
mkdirSync(join(dir, "state"), { recursive: true });
writeFileSync(join(dir, "session.json"), JSON.stringify({ id: "metricsdemo", title: "Image analysis", runtime: "host" }));
const rows = [];
const now = Date.now();
for (const [j, name] of ["studio/qwen4", "studio/qwen4-256", "local/vision-32b"].entries()) {
  const [provider, model] = name.split("/");
  for (let i = 0; i < 92 - j * 8; i++) {
    const input = 500 + ((i * i * 71) % 130000);
    const requestStart = now - (i + 1) * 3600000;
    const firstTokenAt = requestStart + Math.round(150 + input / (3.8 - 0.5 * j));
    const output = 600 + ((i * 61) % 1111);
    rows.push({
      type: "assistant",
      provider,
      model,
      requestStart,
      messageTs: requestStart,
      firstTokenAt,
      endAt: firstTokenAt + Math.round((output * 1000) / (65 + j * 12 + Math.sin(i / 5) * 17)),
      usage: { input, output, cacheRead: 55000, cacheWrite: 4500, cost: { total: 0.039 } },
    });
  }
}
for (const toolName of ["bash", "read", "write"]) {
  for (let i = 0; i < (toolName === "bash" ? 227 : 3); i++)
    rows.push({ type: "tool", toolName, at: now - i * 10000, durationMs: toolName === "bash" ? 2680 : 3, isError: i % 17 === 2 });
}
writeFileSync(join(dir, "state/metrics.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
const second = join(dir, "../metricslong");
mkdirSync(join(second, "state"), { recursive: true });
writeFileSync(join(second, "session.json"), JSON.stringify({ id: "metricslong", title: "Test a different provider", runtime: "host" }));
const longId = "verylongidentifier".repeat(5);
writeFileSync(
  join(second, "state/metrics.jsonl"),
  [
    { ...rows[0], provider: longId, model: longId },
    { ...rows.at(-1), toolName: longId },
  ]
    .map((r) => JSON.stringify(r))
    .join("\n") + "\n",
);
const { app, page } = await launch(installation, process.argv[2]);
const settings = (v) => page.evaluate((p) => window.pico.invoke("app:setSettings", p), v);
const shot = async (name) => {
  if (!process.env.PICO_METRIC_SHOTS) return;
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(process.env.PICO_METRIC_SHOTS, name + ".png"), Buffer.from(png, "base64"));
};
const view = async (width, height, uiScale, theme) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await settings({ uiScale, theme });
  await sleep(220);
};
async function check(name) {
  await page.getByRole("heading", { name: "Models", exact: true }).waitFor();
  await page
    .locator(".table-wrap")
    .first()
    .evaluate((el) => el.closest(".card").scrollIntoView({ block: "center" }));
  await sleep(100);
  await shot(name);
  const result = await page.evaluate(() => {
    const tables = [...document.querySelectorAll(".table-wrap")];
    const page = document.querySelector(".view-scroll,.page");
    const cells = [...tables[0].querySelectorAll("tbody tr:first-child td")];
    const outside = [page, ...tables, ...document.querySelectorAll(".viz-legend, .stat-value, .usage-overview, .card, .table td")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className, el.clientWidth, el.scrollWidth]);
    return {
      width: innerWidth,
      headerTop: document.querySelector(".s-head,.page-head").getBoundingClientRect().top,
      table: tables[0].clientWidth,
      metrics: document.querySelector(".usage-overview").clientWidth,
      columns: cells.length,
      visible: cells.every((el) => el.clientHeight > 0 && el.clientWidth > 0 && el.getBoundingClientRect().right <= innerWidth + 1),
      outside,
    };
  });
  console.log(name, JSON.stringify(result));
  assert.equal(result.headerTop, 0);
  assert.equal(result.columns, 9);
  if (name === "session-wide-sidebar") assert(result.table < 400);
  assert(result.visible);
  assert(result.table >= result.metrics - 44);
  assert.deepEqual(result.outside, []);
}
try {
  await page.locator(".s-item").filter({ hasText: "Image analysis" }).click();
  await page.locator('.s-tabs [aria-label="Metrics"]').click();
  await view(1280, 1040, 1, "dark");
  await check("session");
  await view(910, 740, 1, "light");
  await check("session-narrow");
  await view(1280, 920, 1.5, "dark");
  await check("session-large");
  await settings({ sidebarWidth: 520 });
  await view(1002, 800, 1, "light");
  await settings({ sidebarCollapsed: false });
  await sleep(350);
  await check("session-wide-sidebar");
  await settings({ sidebarWidth: 288 });
  await view(1440, 900, 1, "light");
  await settings({ sidebarCollapsed: false });
  await page.locator('.sidebar [aria-label="Metrics"]').click();
  await check("profile");
  await view(1180, 800, 1.25, "light");
  await check("profile-large");
  await view(720, 500, 1.25, "dark");
  await check("profile-narrow");
  await page.getByLabel("Provider", { exact: true }).selectOption("studio");
  await check("provider");
  await view(1280, 920, 2, "dark");
  await check("provider-zoom");
} finally {
  await installation.cleanup(app);
}

// The name can be present in the DOM while the button only shows its first letter.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBehavior, launch, prepareDataDir, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL });
const config = join(installation.data, "profiles/personal/agent/models.json");
const models = JSON.parse(readFileSync(config, "utf8"));
const longName = "Devstral " + "extended-context-".repeat(6);
models.providers.lan.models[1].name = longName;
writeFileSync(config, JSON.stringify(models));
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const pill = page.locator(".s-head .model-pill");
const label = pill.locator(".ellipsis");
const view = async (width, uiScale, sidebarCollapsed, theme, sidebarWidth = 288) => {
  await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 880), width);
  await call("app:setSettings", { uiScale, sidebarWidth, theme });
  await page.waitForFunction(([w, theme]) => Math.abs(innerWidth - w) <= 1 && document.documentElement.dataset.theme === theme, [width / uiScale, theme]);
  // A resize can briefly enter the overlay layout, which closes the sidebar.
  await call("app:setSettings", { sidebarCollapsed });
  await page.waitForFunction((collapsed) => !!document.querySelector(".sidebar.collapsed") === collapsed, sidebarCollapsed);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const result = await label.evaluate((name) => {
    const header = name.closest(".s-head");
    const title = header.querySelector("h1").getBoundingClientRect();
    const actions = header.querySelector(".s-head-actions");
    return {
      labelWidth: name.clientWidth,
      clipped: name.scrollWidth - name.clientWidth,
      sameRow: name.getBoundingClientRect().top < title.bottom,
      overflow: [header, header.querySelector(".s-head-sub"), actions].some((el) => el.scrollWidth > el.clientWidth + 1),
    };
  });
  console.log(width, uiScale, sidebarCollapsed ? "collapsed" : "expanded", result);
  assert.ok(result.labelWidth > 0);
  assert.equal(result.overflow, false);
  return result;
};

try {
  const { id } = await call("sessions:create", { title: "Release review" });
  await page.locator('[data-session="' + id + '"] .s-open').click();
  await pill.getByText("Qwen3 Coder 30B (LAN)", { exact: true }).waitFor();
  await page.locator('.s-tabs [aria-label="Metrics"]').click();
  await page.addStyleTag({ content: ".sidebar { transition: none !important; }" });
  const zoom = await view(1200, 1.5, true, "dark");
  assert.equal(await label.textContent(), "Qwen3 Coder 30B (LAN)");
  checkBehavior("model-name-zoom", zoom.clipped, 0);
  assert.ok(zoom.sameRow);
  assert.ok(await pill.getByText("medium", { exact: true }).isVisible());
  assert.ok((await pill.locator("svg").boundingBox()).width >= 12, "Picker arrow is compressed");
  assert.equal((await view(1200, 1.5, false, "light")).clipped, 0);
  assert.equal((await view(1440, 1, false, "light")).clipped, 0);
  assert.equal((await view(1280, 2, true, "dark")).clipped, 0);
  await pill.click();
  await page.getByRole("menuitem", { name: "lan/devstral-small", exact: true }).click();
  await pill.getByText(longName, { exact: true }).waitFor();
  await view(1002, 1, false, "light", 520);
  assert.ok((await pill.getAttribute("title")).includes(longName));
  assert.equal((await call("sessions:list"))[0].driver, "none");
} finally {
  await installation.cleanup(app);
}

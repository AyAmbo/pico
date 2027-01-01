// Run against an isolated installation, a mock server and a real Podman session.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkBehavior, launch, mockLan, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
prepareDataDir(installation.data, { mockUrl: process.env.MOCK_URL, profileName: "Studio" });
const agent = join(installation.data, "profiles/personal/agent");
const path = join(agent, "models.json");
const read = () => JSON.parse(readFileSync(path, "utf8"));
const server = (name, port, models) => ({
  name,
  api: "openai-completions",
  baseUrl: "http://host.containers.internal:" + port + "/v1",
  apiKey: "demo-key",
  models,
});
const atlas = {
  id: "atlas",
  name: "Atlas",
  contextWindow: 162144,
  maxTokens: 32768,
  reasoning: true,
  input: ["text", "image"],
  cost: { input: 0.003, output: 0.04, cacheRead: 0.001, cacheWrite: 0.001 },
};
const studio = {
  ...server("LM Studio", 1234, [atlas, { ...atlas, id: "atlas-long", contextWindow: 262144, cost: { ...atlas.cost, input: 0.03 } }]),
  compat: { sendSessionAffinityHeaders: true },
};
const data = {
  providers: {
    studio,
    workshop: server("Workshop", 8000, [{ id: "coder" }]),
    vision: server("Vision", 8100, [{ id: "visual" }, { id: "scout" }]),
    ...read().providers,
  },
};
writeFileSync(path, JSON.stringify(data, null, 2));
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const shot = async (name) => {
  if (!process.env.PICO_PROVIDER_SHOTS) return;
  await sleep(220);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(process.env.PICO_PROVIDER_SHOTS, name + ".png"), Buffer.from(png, "base64"));
};
const view = async (width, height, uiScale, theme) => {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await call("app:setSettings", { uiScale, theme, sidebarCollapsed: uiScale >= 1.4 });
  await sleep(250);
};
const check = async (name) => {
  const clipped = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".page,.providers,.provider-panel,.provider-rail,.provider-option,.provider-tabs,.provider-tabs button,.model-entry,.model-summary,.model-heading,.model-grid,.model-switch,.model-field,.model-actions,.provider-save,.provider-dialog,.modal-body,.model-check,.model-diff,.btn",
      ),
    ]
      .filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
      .map((e) => [e.className, e.clientWidth, e.scrollWidth]),
  );
  console.log(name, clipped);
  assert.deepEqual(clipped, []);
};
const wait = async (test, label, ms = 45000) => {
  const until = Date.now() + ms;
  do {
    if (await test()) return;
    await sleep(100);
  } while (Date.now() < until);
  throw new Error(label);
};
const models = page.locator(".model-heading");
const modal = page.getByRole("dialog");
const first = () => models.first().click();
const choose = (name) => page.locator(".provider-option").filter({ hasText: name }).first().click();
const file = async () => {
  await button("models.json").click();
  await modal.waitFor();
};
page.setDefaultTimeout(12000);
page.on("pageerror", (err) => console.error(err.message));
try {
  const config = await call("providers:config", { profileId: "p1personal" });
  assert.equal(config.schema, true, "schema missing from package");
  await assert.rejects(call("providers:config", { profileId: "inactive" }));
  await button("Settings").click();
  await button("Providers & models").click();
  await button("Reload from disk").waitFor();
  await wait(() => button("Reload from disk").isEnabled(), "inventory did not load");
  assert.equal(await models.count(), 2);
  assert.match(await models.nth(1).innerText(), /atlas-long/);
  assert.match(await models.first().innerText(), /162,144/);
  assert.equal(await page.locator(".providers .availability.yes").count(), 3);
  await first();
  await page.mouse.move(1, 1);
  await view(1470, 940, 1, "dark");
  await check("desktop");
  await shot("providers");
  await button("Copy settings").click();
  await modal.getByLabel("Base prices").check();
  await modal.getByLabel("atlas-long").check();
  assert.match(await modal.locator(".model-diff").innerText(), /0\.03 → 0\.003/);
  await modal.getByRole("button", { name: "Cancel" }).click();
  await button("Use atlas for new sessions").click();
  await page.getByLabel("Context window").fill("174080");
  await page.getByText("Pricing", { exact: false }).filter({ hasText: "USD" }).first().click();
  await view(1120, 830, 1.4, "light");
  await check("compact");
  await shot("providers-compact");
  await view(940, 720, 2, "dark");
  await check("narrow");
  await shot("providers-narrow");
  await view(1470, 940, 1, "dark");
  await file();
  const json = modal.locator("textarea");
  assert(!(await json.inputValue()).includes("demo-key"));
  await button("Reveal & edit").click();
  assert((await json.inputValue()).includes("174080"));
  await button("Apply to draft").click();
  await button("Review changes").click();
  await modal.waitFor();
  await check("review");
  assert(!(await modal.innerText()).includes("demo-key"));
  // Host pi is finishing an unrelated settings change as the default model changes.
  const settings = join(agent, "settings.json");
  const before = JSON.parse(readFileSync(settings));
  mkdirSync(settings + ".lock");
  try {
    await button("Save changes").click();
    await sleep(250);
    writeFileSync(settings, JSON.stringify({ ...before, defaultThinkingLevel: "low" }));
  } finally {
    rmdirSync(settings + ".lock");
  }
  await modal.waitFor({ state: "hidden" });
  assert.equal(read().providers.studio.models[0].contextWindow, 174080);
  assert.deepEqual(read().providers.studio.models[1], studio.models[1]);
  const saved = JSON.parse(readFileSync(settings));
  checkBehavior("provider-settings-lock", [saved.defaultModel, saved.defaultThinkingLevel], ["atlas", "low"]);
  await button("Restore previous").click();
  await button("Review changes").click();
  await button("Save changes").click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(read(), data);
  await button("Connection").click();
  await button("Sign in").click();
  await page.getByRole("dialog", { name: "Allow browser sign-in?" }).waitFor();
  await button("Cancel").click();
  await modal.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".login-term").count(), 0);
  await page.locator("summary").filter({ hasText: "Compatibility" }).click();
  assert.equal(await page.getByLabel("Session affinity headers").inputValue(), "true");
  await check("connection");
  await button("Duplicate provider").click();
  await button("JSON").click();
  assert(!(await json.inputValue()).includes("apiKey"));
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  const external = read();
  external.providers.workshop.name = "External edit";
  writeFileSync(path, JSON.stringify(external));
  await button("Review changes").click();
  await button("Load disk version").click();
  await page.locator(".provider-option").filter({ hasText: "External edit" }).waitFor();
  assert.deepEqual(read(), external);
  await button("Add provider").click();
  await modal.getByPlaceholder("Search provider catalog").fill("openai");
  await modal.locator(".provider-option").first().click();
  await page.locator(".provider-tabs button").first().click();
  await models.first().waitFor();
  await first();
  await page.getByText("Catalog model", { exact: false }).first().waitFor();
  await page.getByLabel("Context window").fill("68000");
  await button("Add provider").click();
  await modal.getByRole("button", { name: "vLLM", exact: true }).click();
  await button("Add model").click();
  await modal.getByLabel("Model ID").fill("studio-new");
  await button("Add to draft").click();
  await page.getByLabel("Display name").fill("Variant");
  await button("Duplicate").click();
  await page.getByLabel("Model ID", { exact: true }).fill("studio-new-v2");
  await button("Review changes").click();
  await modal.waitFor();
  assert.match(await modal.innerText(), /modelOverrides/);
  assert.match(await modal.innerText(), /studio-new-v2/);
  await button("Back to draft").click();
  await button("Appearance").click();
  await button("Providers & models").click();
  await button("Discard").click();
  await modal.getByRole("button", { name: "Discard", exact: true }).click();
  await button("Reload from disk").waitFor();
  assert.deepEqual(read(), external);
  const { id } = await call("sessions:create", { title: "Discovery" });
  await call("container:setOverride", { sessionId: id, override: mockLan(new URL(process.env.MOCK_URL)) });
  await page.locator(".s-item").filter({ hasText: "Discovery" }).first().click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await wait(async () => (await call("sessions:list")).find((s) => s.id === id)?.status === "idle", "startup", 60000);
  await button("Settings").click();
  await button("Providers & models").click();
  await choose("lan");
  await button("Connection").click();
  await page.locator("summary").filter({ hasText: "find models" }).click();
  await page.getByLabel("Session network").selectOption(id);
  await button("Test connection").click();
  await page.locator(".model-discovery [role=status]").waitFor();
  assert.match(await page.locator(".model-discovery [role=status]").innerText(), /HTTP 200.*1 new/);
  await page.getByLabel("mock-coder").check();
  await button("Import selected (1)").click();
  await page.getByLabel("Model ID", { exact: true }).fill("mock-coder");
  await button("Review changes").click();
  const bridge = () => JSON.parse(readFileSync(join(agent, "..", "sessions", id, "state", "bridge.json"), "utf8"));
  const initialDriver = bridge().driverId;
  await page.getByLabel("Restart pi when each session is idle").check();
  await button("Save changes").click();
  await modal.waitFor({ state: "hidden" });
  assert.equal(read().providers.lan.models.at(-1).id, "mock-coder");
  await wait(async () => {
    const session = (await call("sessions:list")).find((s) => s.id === id);
    return session?.status === "idle" && !session.modelsRestartRequired && bridge().driverId !== initialDriver;
  }, "idle restart did not apply");
  console.log("Provider editor, schema, recovery, conflicts, catalog and Podman discovery passed");
} catch (err) {
  await shot("providers-failure");
  console.error((await page.locator("body").innerText()).slice(-800));
  throw err;
} finally {
  await installation.cleanup(app);
}

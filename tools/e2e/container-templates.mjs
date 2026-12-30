// Disposable installation, optional AppImage. The only required images are Minimal and Standard.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL });
const profile = join(data, "profiles/personal");
const legacy = join(profile, "sessions", "legacy14");
mkdirSync(legacy);
writeFileSync(
  join(legacy, "session.json"),
  JSON.stringify({ id: "legacy14", title: "Legacy environment", createdAt: new Date().toISOString(), runtime: "container" }),
);
const { app, page } = await launch(installation, process.argv[2]);
const call = (key, value) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, value]);
const button = (name) => page.getByRole("button", { name, exact: true });
const card = (name) => page.getByRole("article", { name, exact: true });
const shot = async (name) => {
  if (!process.env.PICO_TEMPLATE_SHOTS) return;
  const path = join(process.env.PICO_TEMPLATE_SHOTS, name + ".png");
  await sleep(250);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(path, Buffer.from(png, "base64"));
};
async function checkLayout(name) {
  const size = async (width, height, uiScale, sidebarWidth, theme) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
    await call("app:setSettings", { uiScale, sidebarWidth, sidebarCollapsed: false, theme });
    await sleep(350);
  };
  for (const [width, scale, sidebar] of [
    [1004, 1, 520],
    [1200, 1.4, 288],
  ]) {
    await size(width, 890, scale, sidebar, "light");
    await shot(name + "-" + width);
    const bad = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".page,.settings-nav,.settings-nav button,.view-scroll,.card,.table-wrap,.table td,.template-actions,.template-grid,.session-software,.stat-value,.installed-body,.installed-toggle,.package-checks,.banner,.btn,.segmented,.modal",
        ),
      ]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
    );
    assert.deepEqual(bad, [], name + " at " + width + " px, zoom " + scale + " " + JSON.stringify(bad));
  }
  await size(1280, 950, 1, 288, "dark");
}
const sessions = () => call("sessions:list");
const status = async (sessionId) => (await sessions()).find((s) => s.id === sessionId);
async function wait(test, timeout = 30000) {
  const end = Date.now() + timeout;
  do {
    if (await test()) return;
    await sleep(100);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + test.toString());
}
const active = async (id) => wait(async () => ["finished", "idle"].includes((await status(id))?.status), 90000);
const bash = async (sessionId, command) => {
  const r = await call("session:bash", { sessionId, command, excludeFromContext: true, requestId: "softwaretest" });
  assert.equal(r.exitCode, 0, r.output);
  return r.output.trim();
};
const worker = async (sessionId) => {
  const { name } = await call("session:containerInfo", { sessionId });
  return execFileSync("podman", ["inspect", "--type", "container", "--format", "{{.Id}}", name], { encoding: "utf8", env: installation.env }).trim();
};
try {
  await button("Settings").click();
  await button("Container templates").click();
  await card("Standard").waitFor();
  await checkLayout("templates");
  await shot("templates");
  await card("Standard").getByRole("button", { name: "Duplicate" }).click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Template name").fill("Image tools");
  await form.getByLabel("APT packages").fill("--unsafe");
  await button("Save template").click();
  await form.getByRole("alert").waitFor();
  await form.getByLabel("APT packages").fill("");
  await button("Save template").click();
  await card("Image tools").waitFor();
  let custom = (await call("templates:list")).templates.find((t) => t.name === "Image tools");
  if (!custom.ready) {
    await card("Image tools").getByRole("button", { name: "Build" }).click();
    await card("Image tools").getByText("Ready", { exact: true }).waitFor({ timeout: 600000 });
  }
  await page.getByLabel("Default for new sessions").selectOption(custom.id);
  await wait(async () => (await call("templates:list")).defaultId === custom.id);
  const { id } = await call("sessions:create", { title: "Image research" });
  assert.equal((await status(id)).template.version, 1);
  await card("Image tools").getByRole("button", { name: "Edit" }).click();
  await form.getByLabel("APT packages").fill("tree");
  await form.getByLabel("Python packages").fill("requests");
  await shot("template-editor");
  await button("Save version 2").click();
  await form.waitFor({ state: "detached" });
  assert.equal((await call("templates:list")).templates.find((t) => t.id === custom.id).version, 2);
  assert.equal((await status(id)).template.version, 1);
  await page.getByLabel("Default for new sessions").selectOption("standard");
  await wait(async () => (await call("templates:list")).defaultId === "standard");
  await page.locator(".s-item").filter({ hasText: "Image research" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await active(id);
  const original = await worker(id);
  await bash(
    id,
    `set -e
test "$HOME" = /pico/tools
which pip
python3 -c 'from PIL import Image; import sys; assert sys.prefix == "/pico/tools/python"'
echo ready > ~/.local/bin/marker
mkdir -p ~/.cache
echo cache > ~/.cache/test
convert -version`,
  );
  const models = join(profile, "agent/models.json");
  writeFileSync(models, readFileSync(models, "utf8").replaceAll("131072", "65536"));
  await wait(async () => (await status(id)).modelsRestartRequired);
  await call("session:restartRuntime", { sessionId: id });
  assert.equal(await worker(id), original);
  const grant = join(installation.dir, "demo");
  mkdirSync(grant);
  await call("grants:add", { sessionId: id, hostPath: grant, mode: "ro" });
  await active(id);
  assert.notEqual(await worker(id), original);
  assert.equal(await bash(id, "cat ~/.local/bin/marker"), "ready");
  await button("Container").click();
  await page.locator(".installed-toggle").click();
  await button("Clear cache").waitFor();
  await page.locator(".session-software").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.locator(".container-mounts summary").click();
  await checkLayout("software");
  await page.locator(".container-mounts summary").click();
  await page.locator(".session-software").evaluate((el) => el.scrollIntoView({ block: "start" }));
  await shot("software");
  await button("Clear cache").click();
  await form.getByRole("button", { name: "Clear cache" }).click();
  await wait(async () => (await call("session:software", { sessionId: id })).cacheBytes === 0);
  await button("Save to template").click();
  await form.getByLabel("Template name").fill("Snapshot");
  await button("Save template").click();
  await form.waitFor({ state: "detached" });
  console.log("Pinned template, environment, model restart, folder change, package scan and cache cleanup passed.");
  await button("More new-session options").click();
  await page.getByRole("menuitem", { name: "New from template…" }).click();
  await form.getByLabel("Container template").selectOption("minimal");
  await button("Create session").click();
  await wait(async () => (await sessions()).some((s) => s.template?.id === "minimal"));
  const other = (await sessions()).find((s) => s.template?.id === "minimal").id;
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await active(other);
  await bash(other, "test ! -e ~/.local/bin/marker && test ! -x /usr/bin/convert");
  await page.locator(".s-item").filter({ hasText: "Legacy environment" }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await active("legacy14");
  assert.equal((await status("legacy14")).template, undefined);
  const legacyId = await worker("legacy14");
  await call("session:restartRuntime", { sessionId: "legacy14" });
  assert.equal(await worker("legacy14"), legacyId);
  await button("Container").click();
  await page.getByLabel("Session template").selectOption("standard");
  await button("Apply template").click();
  await form.getByRole("button", { name: "Apply template" }).click();
  await wait(async () => (await status("legacy14")).template?.id === "standard");
  await active("legacy14");
  await bash("legacy14", "test -x /usr/bin/convert && test ! -e ~/.local/bin/marker");
  console.log("New-session picker, independent tool folders and opt-in legacy migration passed.");
} catch (error) {
  console.error((await page.locator("body").innerText()).slice(-1400));
  await shot("failure");
  throw error;
} finally {
  await installation.cleanup(app);
}

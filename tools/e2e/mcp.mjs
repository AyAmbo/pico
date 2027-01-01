import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";
import { mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const root = join(test.data, "profiles/personal");
import { mock, server } from "../fixtures/mcp.mjs";
// Emulate a one-time setup inside the session. A second setup would hide the regression.
const ext = join(root, "agent/extensions");
mkdirSync(ext, { recursive: true });
writeFileSync(
  join(ext, "probe-mcp.ts"),
  `
import { existsSync, writeFileSync } from 'node:fs';
export default function(pi) {
  if(existsSync('/workspace/initialized')) return;
  writeFileSync(process.env.PI_CODING_AGENT_DIR+'/mcp.json',JSON.stringify({mcpServers:{sample:${JSON.stringify(server)}}}));
  writeFileSync('/workspace/initialized','ok');
}`,
);
const { app, page } = await launch(test, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
try {
  const { id: sessionId } = await call("sessions:create", { title: "MCP check" });
  const dir = join(root, "sessions", sessionId);
  const params = { sessionId };
  const getTools = async () => {
    for (let i = 0; i < 35; i++) {
      const tools = await call("session:mcp", params);
      if (tools.includes("mcp__sample__ping")) return tools;
      await sleep(200);
    }
    return [];
  };
  await call("policy:rescan", params);
  await call("session:start", params);
  const before = await getTools();
  console.log("Before restart", before, existsSync(join(dir, ".agent-view/mcp.json")));
  assert.deepEqual(before, ["mcp__sample__ping"]);
  assert.ok((await call("session:restartRuntime", params)).ok);
  assert.equal(readFileSync(join(dir, "workspace/initialized"), "utf8"), "ok");
  const after = await getTools();
  console.log("After restart", after, existsSync(join(dir, ".agent-view/mcp.json")));
  checkBehavior("mcp-restart", after, before);
  const profileId = "p1personal";
  const status = (reconnect) => call("mcp:status", { profileId, sessionId, reconnect });
  assert.equal((await status()).servers[0].state, "connected");
  // A local server can report tools through the extension inventory. Those
  // names must never become profile defaults or another session's inventory.
  const second = await call("sessions:create", { title: "Independent" });
  const sample = async (id) =>
    (await call("policy:get", { sessionId: id })).inventory.tools.filter((t) => t.name.startsWith("mcp__sample__")).map((t) => t.name);
  assert.deepEqual(await call("mcp:list", { profileId }), []);
  assert.ok((await status()).tools.includes("mcp__sample__ping"));
  await call("session:prompt", { ...params, text: "/pico-inventory" });
  for (let i = 0; i < 50 && !(await sample(sessionId)).length; i++) await sleep(100);
  assert.deepEqual(await sample(sessionId), ["mcp__sample__ping"]);
  checkBehavior("mcp-local-scope", [await sample(null), await sample(second.id)], [[], []]);
  await call("session:stop", params);
  // A stale local setup must never shadow the selected remote or reactivate
  // an imported server which is explicitly off.
  writeFileSync(
    join(dir, ".agent-view/mcp.json"),
    JSON.stringify({ mcpServers: { sample: server, remote: { command: "missing-old-command" }, imported: server } }),
  );
  mkdirSync(join(dir, "workspace/.pi"), { recursive: true });
  writeFileSync(join(dir, "workspace/.pi/mcp.json"), JSON.stringify({ mcpServers: { project: server } }));
  page.setDefaultTimeout(20000);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const toggle = (name) => page.getByRole("switch", { name, exact: true });
  const layouts = async (label) => {
    for (const [uiScale, theme] of [
      [1, "dark"],
      [1.5, "light"],
      [2, "dark"],
    ]) {
      await call("app:setSettings", { uiScale, theme });
      await sleep(250);
      const overflow = await page
        .locator(".mcp-panel,.mcp-entry,.mcp-scope,.mcp-panel .btn,.mcp-actions,.mcp-form,.mcp-grid,.mcp-secret,.perm-toolbar,.perm-row,.modal,.settings-nav")
        .evaluateAll((els) => els.filter((e) => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
      if (process.env.PICO_REVIEW_DIR)
        writeFileSync(
          join(process.env.PICO_REVIEW_DIR, label + "-" + uiScale + ".png"),
          Buffer.from(
            await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")),
            "base64",
          ),
        );
      assert.deepEqual(overflow, [], label + " at " + uiScale + "x");
    }
    await call("app:setSettings", { uiScale: 1, theme: "dark" });
    await page.waitForFunction(() => innerWidth > 1000);
    await call("app:setSettings", { sidebarCollapsed: false });
  };
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "MCP", exact: true }).click();
  await button("Add server").waitFor();
  assert.equal(await page.getByText("mcp__sample__ping", { exact: true }).count(), 0);
  await button("Add server").click();
  await page.getByLabel("Server name").fill("remote");
  await page.getByRole("combobox", { name: "Connection", exact: true }).selectOption("http");
  await page.getByLabel("Streamable HTTP URL").fill(new URL("/mcp", process.env.MOCK_URL).href);
  await button("Add header").click();
  await page.getByLabel("Name 1", { exact: true }).fill("Authorization");
  await page.getByLabel("Private value 1").fill("Bearer synthetic-test");
  await layouts("mcp-editor");
  await button("Save server").click();
  await toggle("Enable server remote").waitFor();
  assert.ok(!JSON.stringify(await call("mcp:list", { profileId })).includes("synthetic-test"));
  const file = join(test.dir, "export.json");
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, file);
  await button("Export remote").click();
  for (let i = 0; i < 60 && !existsSync(file); i++) await sleep(50);
  assert.ok(!readFileSync(file, "utf8").includes("synthetic-test"));
  await button("Duplicate remote").click();
  assert.equal(await page.getByLabel("Private value 1").count(), 0);
  await button("Cancel").click();
  await page
    .locator('.mcp-panel input[type="file"]')
    .setInputFiles({ name: "mcp.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ mcpServers: { imported: server } })) });
  await toggle("Enable server imported").waitFor();
  assert.equal(await toggle("Enable server imported").getAttribute("aria-checked"), "false");
  const imported = page.getByText("Imported servers are off", { exact: true }).first();
  await imported.waitFor();
  const inlineImport = await imported.evaluate((el) => !!el.closest(".mcp-panel"));
  await layouts("mcp-profile");
  await page.locator("#mcp-scope").selectOption(sessionId);
  await toggle("Enable server remote").click();
  await page.locator('[aria-label="Enable server remote"][aria-checked="true"]').waitFor();
  assert.equal((await call("mcp:list", { profileId })).find((s) => s.name === "remote").enabled, false);
  for (const [name, kind, exposure] of [
    ["local", "session", "direct"],
    ["companion", "managed", "direct"],
    ["later", "session", "deferred"],
    ["script", "session", "codemode"],
    ["muted", "session", "hidden"],
    ["broken", "session", "direct"],
  ]) {
    const draft = {
      ...server,
      command: name === "broken" ? "pico-no-such-server" : "node",
      name,
      kind,
      exposure,
      cwd: "",
      url: "",
      timeout: 10,
      enabled: true,
    };
    if (kind === "managed")
      draft.args = ["-e", 'if(process.env.TEST_VALUE!=="private"||require("node:fs").existsSync("/workspace/initialized"))process.exit(1);' + mock];
    await call("mcp:change", { profileId, action: { type: "save", draft, values: kind === "managed" ? { TEST_VALUE: "private" } : {} } });
  }
  assert.equal(await status(), null);
  await button("Start & check").click();
  await button("Test and reconnect companion").waitFor({ timeout: 70000 });
  const connections = await status();
  console.log(
    "Status",
    connections.servers.map((s) => s.name + " " + s.state),
  );
  assert.equal(connections.servers.filter((s) => s.state === "connected").length, 7);
  assert.ok(!connections.servers.some((s) => ["project", "imported"].includes(s.name)));
  assert.equal(connections.servers.find((s) => s.name === "broken").state, "failed");
  assert.ok(connections.tools.includes("mcp__muted__ping"));
  assert.ok(!(await call("session:mcp", params)).includes("mcp__muted__ping"));
  await page.locator(".s-item").filter({ hasText: "MCP check" }).first().click();
  await button("Permissions").click();
  await page.getByRole("radio", { name: "MCP", exact: true }).click();
  await button("Test and reconnect companion").click();
  const confirmation = page.getByText("companion connected", { exact: true }).first();
  await confirmation.waitFor();
  checkBehavior("mcp-inline-feedback", await confirmation.evaluate((el) => !!el.closest(".mcp-entry")), true);
  checkBehavior("mcp-import-feedback", inlineImport, true);
  const entry = page.locator(".mcp-entry").filter({ has: toggle("Enable server local") });
  await entry.locator("summary").click();
  const row = entry.getByRole("radiogroup", { name: "Permission for mcp__local__ping" });
  assert.equal(await row.getByRole("radio", { name: "Ask" }).getAttribute("aria-checked"), "true");
  await row.getByRole("radio", { name: "Allow" }).click();
  await row.locator("[aria-checked=true]").filter({ hasText: "Allow" }).waitFor();
  await layouts("mcp-session");
  await button("Conversation").click();
  const box = page.locator(".composer textarea").first();
  const probe = async (target) => {
    const reply = page.getByText("Probe completed for " + target + ".", { exact: true });
    const previous = await reply.count();
    await box.fill("MCP probe " + target);
    await box.press("Enter");
    if (target !== "local") await page.getByText("Allow once", { exact: true }).first().click({ timeout: 15000 });
    await reply.nth(previous).waitFor({ timeout: 12000 });
    console.log("Success", target);
  };
  for (const target of ["sample", "local", "companion"]) await probe(target);
  checkBehavior("mcp-local-after-turn", [await sample(null), await sample(second.id)], [[], []]);
  await box.fill("MCP probe loop");
  await box.press("Enter");
  await page
    .getByText(/Stopped after three identical failed MCP calls/)
    .first()
    .waitFor();
  assert.equal((await call("sessions:list"))[0].status, "interrupted");
  await probe("remote");
  const [worker] = await call("containers:list");
  assert.equal(worker.session.id, sessionId);
  const companions = () =>
    execFileSync("podman", ["ps", "--filter", "label=pico.mcp-for=" + worker.name, "--format", "{{.ID}}"], { encoding: "utf8", env: test.env }).trim();
  assert.ok(companions());
  await call("session:stop", params);
  assert.equal(companions(), "");
  await call("containers:manage", { containerId: worker.id, action: "delete" });
  assert.deepEqual(await call("containers:list"), []);
  await call("session:start", params);
  assert.notEqual((await call("containers:list"))[0].id, worker.id);
  const reconnected = await status();
  for (const name of ["sample", "companion", "remote"]) assert.equal(reconnected.servers.find((s) => s.name === name)?.state, "connected", name);
  await probe("local");
  console.log("New container reconnected session, companion and HTTP tools");
  await call("policy:setOverride", { sessionId, override: { extensions: { "builtin:mcp": false } } });
  assert.equal((await status()).available, false);
  assert.equal(companions(), "");
  assert.deepEqual(await call("session:mcp", params), []);
  console.log("MCP disabled");
  await call("session:stop", params);
  writeFileSync(join(root, "pico-mcp.json"), "broken");
  await call("policy:setOverride", { sessionId, override: {} });
  await call("session:start", params);
  assert.equal((await status()).available, false);
  assert.ok((await call("session:commands", params)).length > 0);
  console.log("Malformed library left pi usable.");
} catch (error) {
  console.log("UI", (await page.locator("body").innerText()).slice(-900));
  throw error;
} finally {
  await test.cleanup(app);
}

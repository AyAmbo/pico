import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mock, server } from "../fixtures/mcp.mjs";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
const podman = (...args) => execFileSync("podman", args, { env: test.env, encoding: "utf8", timeout: 20000 }).trim();
const profileId = "p1personal";
const change = (action) => call("mcp:change", { profileId, action });
const save = (name, kind = "session", enabled = true, values = {}, args = server.args) =>
  change({
    type: "save",
    draft: { ...server, enabled, name, kind, url: kind === "http" ? new URL("/mcp", process.env.MOCK_URL).href : "", cwd: "", timeout: 8, args },
    values,
  });
async function wait(check, label) {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await sleep(100);
  }
  throw Error("Timeout waiting for " + label);
}
// Collect independent checks so a comparison build reports each failing behavior.
const failures = [];
function verify(id, actual, expected) {
  try {
    checkBehavior(id, actual, expected);
  } catch (e) {
    failures.push(e);
  }
}
try {
  const { id: sessionId } = await call("sessions:create", { title: "MCP lifecycle" });
  const { id: other } = await call("sessions:create", { title: "Stopped control" });
  const params = { sessionId };
  const state = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
  const live = async (reconnect) => (await call("mcp:status", { profileId, sessionId, reconnect })).servers;
  const names = async () =>
    (await live())
      .filter((s) => s.state === "connected")
      .map((s) => s.name)
      .sort();
  const tools = () => call("session:mcp", params);
  const starts = () =>
    readFileSync(join(test.data, "logs", "pico.log"), "utf8")
      .split("\n")
      .filter((x) => x.includes("start shared pi session")).length;
  await call("policy:rescan");
  await call("session:start", params);
  const initial = starts();
  assert.ok(initial > 0);
  const t = performance.now();
  await save("unused", "session", false);
  await change({ type: "import", json: JSON.stringify({ mcpServers: { another: server } }) });
  console.log("Add and import inactive servers (ms)", Math.round(performance.now() - t));
  verify("inactive-mcp", starts() - initial, 0);
  assert.equal((await call("sessions:list")).find((s) => s.id === other).driver, "none");
  const dir = join(test.data, "profiles/personal/sessions", sessionId, ".agent-view");
  writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { unused: server, another: server, "shadow-name": server } }));
  await call("session:reload", params);
  await wait(async () => (await names()).includes("shadow-name"), "local setup");
  assert.deepEqual(await names(), ["shadow-name"]);
  await save("shadow_name", "session", false);
  assert.deepEqual(await names(), []);
  await call("session:stop", params);
  await save("companion", "managed");
  const literal = "literal$PICO_TEST_VALUE";
  await save("local", "session", true, { NOTE: literal }, ["-e", "if(process.env.NOTE!==" + JSON.stringify(literal) + ")process.exit(1);" + mock]);
  await save("remote", "http", true, { Authorization: "Bearer " + literal });
  await save("alpha");
  const servers = await save("beta");
  const pair = servers.filter((s) => ["alpha", "beta"].includes(s.name));
  await call("session:start", params);
  await wait(async () => (await names()).includes("companion"), "companion ready");
  verify(
    "mcp-literals",
    (await names()).filter((s) => ["local", "remote"].includes(s)),
    ["local", "remote"],
  );
  const [worker] = await call("containers:list");
  assert.equal(worker.session.id, sessionId);
  const owner = createHash("sha256").update(test.data).digest("hex").slice(0, 12);
  assert.equal(podman("inspect", "--format", '{{index .Config.Labels "pico.root"}}', worker.id), owner);
  const helper = (label) => podman("ps", "--no-trunc", "--filter", "label=pico." + label + "-for=" + worker.name, "--format", "{{.ID}}");
  const original = helper("mcp");
  assert.match(original, /^[0-9a-f]{64}$/);
  assert.equal(podman("inspect", "--format", '{{index .Config.Labels "pico.mcp-for"}}', original), worker.name);
  await live("companion");
  assert.equal(helper("mcp"), original);
  podman("stop", "--time=1", original);
  await wait(async () => (await live()).find((s) => s.name === "companion")?.state === "disconnected", "disconnected companion");
  const stale = (await tools()).includes("mcp__companion__ping");
  const reconnect = await live("companion");
  const replacement = helper("mcp");
  verify(
    "mcp-reconnect",
    [stale, !!replacement && replacement !== original, reconnect.find((s) => s.name === "companion")?.state, (await tools()).includes("mcp__companion__ping")],
    [false, true, "connected", true],
  );
  assert.ok((await names()).includes("alpha"));
  if (replacement && replacement !== original) {
    await page.locator('[data-session="' + sessionId + '"] .s-open').click();
    await page.locator(".composer textarea").first().waitFor();
    await call("session:prompt", { ...params, text: "MCP probe companion" });
    await page.getByText("Allow once", { exact: true }).first().click({ timeout: 15000 });
    await page.getByText("Probe completed for companion.", { exact: true }).waitFor({ timeout: 12000 });
    await wait(async () => !(await state()).workInProgress, "post-recovery turn");
    console.log("The replacement answered a tool call.");
  }
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "MCP", exact: true }).click();
  await page.locator("#mcp-scope").selectOption(sessionId);
  const control = (n) => page.getByRole("switch", { name: "Enable server " + n, exact: true });
  await control("alpha").click();
  await sleep(100);
  await control("beta").click();
  await wait(async () => (await call("policy:get", params)).override?.mcp?.[pair[1].id] === false, "second switch");
  await wait(async () => {
    const c = await state();
    return !c.pendingMountChange && c.driver === "shared" && ["idle", "finished"].includes(c.status) && !c.workInProgress;
  }, "two switches");
  await page.locator('[aria-label="Enable server beta"][aria-checked="false"]').waitFor();
  const tree = await call("policy:get", params);
  verify(
    "mcp-switches",
    [
      ...pair.map((s) => tree.effective.mcp?.[s.id] ?? s.enabled),
      await control("alpha").isChecked(),
      (await names()).some((n) => ["alpha", "beta"].includes(n)),
    ],
    [false, false, false, false],
  );
  if (!failures.length) {
    await control("alpha").click();
    await control("beta").click();
    await wait(async () => {
      const c = await state();
      return !c.pendingMountChange && c.driver === "shared" && ["idle", "finished"].includes(c.status) && !c.workInProgress && (await names()).includes("beta");
    }, "enabled pair");
    assert.ok((await names()).includes("alpha"));
    assert.deepEqual(pair.map((s) => s.name).sort(), ["alpha", "beta"]);
    const overrides = (await call("policy:get", params)).override;
    assert.ok(pair.every((s) => overrides?.mcp?.[s.id] !== false));
  }
  await call("session:stop", params);
  await call("policy:setOverride", { sessionId, override: {} });
  assert.equal(helper("models"), "");
  const started = call("session:start", params);
  await wait(() => !!helper("models"), "model service startup");
  assert.equal((await state()).driver, "none", "missed the startup window");
  await change({ type: "remove", id: pair[1].id, revision: pair[1].revision });
  await started;
  await wait(async () => (await names()).includes("alpha"), "remaining server");
  verify("mcp-during-start", [(await names()).includes("beta"), (await state()).pendingMountChange], [false, false]);
  await call("session:stop", params);
  assert.equal(helper("mcp"), "");
  assert.deepEqual(failures, []);
} finally {
  await test.cleanup(app);
}

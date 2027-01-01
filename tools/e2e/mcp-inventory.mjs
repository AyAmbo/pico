// A stopped session's local discovery must not become a profile discovery
// when a server with the same name is selected on the next launch.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { server } from "../fixtures/mcp.mjs";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
try {
  const { id: sessionId } = await call("sessions:create", { title: "Discovery scope" });
  const profile = join(test.data, "profiles/personal");
  const local = join(profile, "sessions", sessionId, "state", "inventory.json");
  const cache = join(profile, "inventory.json");
  const agent = join(profile, "sessions", sessionId, ".agent-view");
  mkdirSync(agent, { recursive: true });
  const neighbor = "mcp__sample___ping";
  writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { sample_: server, sample__dev: server } }));
  const stale = "mcp__sample__local_only";
  const fresh = "mcp__sample__ping";
  const cached = (tool) => existsSync(cache) && readFileSync(cache, "utf8").includes(tool);
  const names = async (id) => (await call("policy:get", { sessionId: id })).inventory.tools.map((t) => t.name);
  writeFileSync(local, JSON.stringify({ driverId: "previous", tools: [{ name: stale }] }));
  await call("policy:rescan");
  await call("mcp:change", {
    profileId: "p1personal",
    action: { type: "save", draft: { ...server, name: "sample", enabled: true, kind: "session", cwd: "", url: "", timeout: 8 }, values: {} },
  });
  assert.ok((await names(sessionId)).includes(stale));
  assert.ok(!(await names(null)).includes(stale));
  // Sample the cache during startup as a later fresh report can hide a leak.
  let leaked = false;
  const observer = setInterval(() => {
    leaked ||= cached(stale);
  }, 25);
  try {
    await call("session:start", { sessionId });
    const connected = async () => {
      const current = await call("session:mcp", { sessionId });
      return [fresh, neighbor, "mcp__sample__dev__ping"].every((t) => current.includes(t));
    };
    for (let i = 0; i < 100 && !(await connected()); i++) await sleep(100);
    assert.ok(await connected(), "All three servers must be running");
    await call("session:prompt", { sessionId, text: "/pico-inventory" });
    for (let i = 0; i < 100 && !cached(fresh); i++) await sleep(100);
    assert.ok((await names(sessionId)).includes(fresh), "Session discovery did not refresh");
    assert.ok((await names(null)).includes(fresh), "Current profile discovery did not arrive");
    const shared = (await names(null)).filter((t) => t.startsWith("mcp__sample"));
    // A late atomic replacement from a retired driver must also be ignored.
    writeFileSync(local + ".tmp", JSON.stringify({ driverId: "previous", tools: [{ name: stale }] }));
    renameSync(local + ".tmp", local);
    await sleep(600);
    checkBehavior("mcp-current-driver", [leaked, (await names(null)).includes(stale), cached(fresh)], [false, false, true]);
    await page.keyboard.press("Control+,");
    await page.locator(".settings-nav").getByRole("button", { name: "MCP", exact: true }).click();
    await page.locator("#mcp-scope").selectOption(sessionId);
    await page.getByRole("button", { name: "Test and reconnect sample_", exact: true }).waitFor();
    const listed = (name) =>
      page
        .locator(".mcp-entry")
        .filter({ has: page.getByRole("button", { name: "Test and reconnect " + name, exact: true }) })
        .locator(".mcp-tools .mono")
        .allTextContents();
    checkBehavior(
      "mcp-exact-owner",
      [shared, await listed("sample"), await listed("sample_"), await listed("sample__dev")],
      [[fresh], [fresh], [neighbor], ["mcp__sample__dev__ping"]],
    );
  } finally {
    clearInterval(observer);
  }
} finally {
  await test.cleanup(app);
}

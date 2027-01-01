// Reconnect with the keyboard, then remove a discovered server while its
// session is stopped. The same panel must reflect the updated inventory.
import assert from "node:assert/strict";
import { server } from "../fixtures/mcp.mjs";
import { checkBehavior, launch, prepareDataDir, sleep, testInstallation } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (key, v) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, v]);
const button = (name) => page.getByRole("button", { name, exact: true });
const name = "mcp__sample__ping";
const listed = async () => (await call("policy:get", { sessionId: null })).inventory.tools.some((t) => t.name === name);
try {
  const { id: sessionId } = await call("sessions:create", { title: "MCP permissions" });
  await call("policy:rescan");
  await call("mcp:change", {
    profileId: "p1personal",
    action: { type: "save", draft: { ...server, name: "sample", enabled: true, kind: "session", cwd: "", url: "", timeout: 8 }, values: {} },
  });
  await call("session:start", { sessionId });
  await page.keyboard.press("Control+,");
  await page.locator(".settings-nav").getByRole("button", { name: "MCP", exact: true }).click();
  const scope = page.locator("#mcp-scope");
  await scope.selectOption(sessionId);
  await page.locator('.mcp-state[data-state="connected"]').waitFor();
  const reconnect = button("Test and reconnect sample");
  await reconnect.focus();
  await page.keyboard.press("Enter");
  await page.getByText("sample connected", { exact: true }).first().waitFor();
  const focused = await reconnect.evaluate((el) => el === document.activeElement);
  await call("session:prompt", { sessionId, text: "/pico-inventory" });
  for (let i = 0; i < 80 && !(await listed()); i++) await sleep(100);
  assert.ok(await listed(), "Profile discovery did not arrive");
  await call("session:stop", { sessionId });
  await scope.selectOption("");
  const tool = page.getByText(name, { exact: true });
  await tool.waitFor({ state: "attached" });
  await button("Remove sample").click();
  await button("Remove server").click();
  await button("Remove sample").waitFor({ state: "detached" });
  assert.equal(await listed(), false);
  for (let i = 0; i < 40 && (await tool.count()); i++) await sleep(50);
  checkBehavior("mcp-panel-refresh", [focused, await tool.count(), (await call("sessions:list"))[0].driver], [true, 0, "none"]);
} finally {
  await test.cleanup(app);
}

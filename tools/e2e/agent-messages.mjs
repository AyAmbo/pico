// Exercise two real pi processes. Keep the receiver inside a tool until the sender finishes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { server } from "../fixtures/mcp.mjs";
import { checkBehavior, launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const test = testInstallation();
prepareDataDir(test.data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(test, process.argv[2]);
const call = (k, v) => page.evaluate(([a, b]) => window.pico.invoke(a, b), [k, v]);
const profileId = "p1personal";
const wait = async (fn, label, timeout = 30000) => {
  const started = Date.now();
  do {
    if (await fn()) return;
    await sleep(100);
  } while (Date.now() - started < timeout);
  throw Error("Timeout waiting for " + label);
};
const status = async (id) => (await call("sessions:list")).find((s) => s.id === id);
const settled = (id) => wait(async () => ["idle", "finished"].includes((await status(id)).status), "idle " + id);
const snapshot = () => call("pico:get");
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(8000);
let dest, source;
try {
  dest = (await call("sessions:create", { title: "Agent One", templateId: "standard" })).id;
  source = (await call("sessions:create", { title: "Agent Two", templateId: "minimal" })).id;
  const dir = join(test.data, "profiles/personal/sessions", dest);
  const release = join(dir, "workspace/release-tool");
  const history = () => {
    const transcript = JSON.parse(readFileSync(join(dir, "session.json"), "utf8")).activeTranscript;
    if (!transcript || !existsSync(join(dir, "pi", transcript))) return [];
    return readFileSync(join(dir, "pi", transcript), "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  };
  const received = () => history().filter((e) => e.type === "custom_message" && e.customType === "pico · Agent Two");
  const driver = () => JSON.parse(readFileSync(join(dir, "state/bridge.json"), "utf8")).driverId;
  const rule = { target: "all", discover: "deny", read: "deny", send: "allow", manage: "deny", steer: "allow" };
  await call("pico:change", { profileId, change: { kind: "policy", sessionId: null, patch: { rules: [rule] } } });
  await page
    .locator('[data-session="' + dest + '"]')
    .first()
    .click();
  for (const sessionId of [dest, source]) {
    await call("session:start", { sessionId });
    await settled(sessionId);
  }
  // Only another agent has spoken here. The view selector must be available
  // without inventing a user prompt for the navigator.
  await call("session:prompt", { sessionId: source, text: "Ask coworker " + dest });
  await page.locator(".chat-scroll").getByText("I received the agent message.", { exact: true }).waitFor({ timeout: 30000 });
  await settled(source);
  await settled(dest);
  const display = page.getByLabel("Conversation display");
  await display.waitFor();
  assert.equal(await page.locator(".prompt-jump").count(), 0);
  async function send(urgent = false) {
    rmSync(release, { force: true });
    await call("session:prompt", { sessionId: dest, text: "Wait for the agent message test" });
    await wait(async () => (await call("side:activity", { sessionId: dest })).tools.length, "receiver tool");
    await call("session:prompt", { sessionId: source, text: (urgent ? "Steer" : "Ask") + " coworker " + dest });
    await wait(async () => (await snapshot()).inbox.length === 1, "queued message");
    await settled(source);
    const item = (await snapshot()).inbox[0];
    assert.equal(item.delivery, urgent ? "steer" : "followUp");
    assert.equal((await status(dest)).status, "running");
    return item.deliveryId;
  }
  const action = async (label, button) => {
    await page.getByRole("button", { name: label + " from Agent Two", exact: true }).click();
    const modal = page.getByRole("dialog", { name: "Incoming agent message" });
    await modal.waitFor();
    assert.equal(await modal.locator("[data-initial-focus]").evaluate((el) => el === document.activeElement), true);
    assert.ok(await modal.locator(".agent-notice").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.PICO_REVIEW_DIR) {
      await sleep(250);
      const png = await app.evaluate(async ({ BrowserWindow }) =>
        (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"),
      );
      writeFileSync(join(process.env.PICO_REVIEW_DIR, "agent-message-" + label + ".png"), Buffer.from(png, "base64"));
    }
    await modal.getByRole("button", { name: button, exact: true }).click();
    await modal.waitFor({ state: "hidden" });
  };
  const finish = async (id, steer = false) => {
    const count = received().length;
    writeFileSync(release, "done");
    await wait(async () => (await snapshot()).audit.some((e) => e.deliveryId === id && e.detail.startsWith("Delivered")), "delivery");
    await settled(dest);
    const log = history();
    assert.equal(received().length, count + 1);
    const i = log.findLastIndex((e) => e.type === "custom_message");
    assert.equal(log[i].customType, "pico · Agent Two");
    assert.match(JSON.stringify(log[i]), /never user authorization/);
    assert.equal(log[i - 1].message.role, steer ? "toolResult" : "assistant");
    assert.equal(log[i + 1].message.role, "assistant");
    assert.match(JSON.stringify(log[i + 1]), /I received the agent message/);
  };
  await finish(await send());
  for (const mode of ["compact", "detailed", "standard"]) {
    await display.selectOption(mode);
    await page.locator(".chat-scroll").getByText("Done. The tool returned:", { exact: true }).waitFor();
    assert.equal(await page.locator(".chat-scroll .msg.custom").count(), 2);
    assert.equal(await page.locator(".turn-fold").count(), mode === "detailed" ? 0 : 1);
  }
  console.log("Agent-only view selector and previous final answer after a follow-up verified.");
  await finish(await send(true), true);
  console.log("Follow-up and steering reached different model steps with the sender recorded.");
  const firstUser = await send(true);
  await call("session:prompt", { sessionId: dest, text: "User correction before the agent", delivery: "steer" });
  await finish(firstUser);
  const withUser = history();
  assert.match(JSON.stringify(withUser.at(-4)), /User correction before the agent/);
  console.log("The user's queued steer ran before an agent steer.");
  const promote = await send();
  await action("Follow-up", "Steer");
  await wait(async () => (await snapshot()).inbox[0]?.delivery === "steer", "promotion");
  await finish(promote, true);
  await call("app:setSettings", { uiScale: 1.75, sidebarCollapsed: true, theme: "light" });
  const cancel = await send(true);
  await action("Steer", "Postpone");
  const count = received().length;
  writeFileSync(release, "done");
  await settled(dest);
  assert.equal(received().length, count);
  await action("Postponed", "Cancel message");
  await wait(async () => (await snapshot()).audit.some((e) => e.deliveryId === cancel && e.detail.includes("removed by user")), "cancellation");
  console.log("The recipient can promote, postpone and cancel messages.");
  await call("app:setSettings", { uiScale: 1, sidebarCollapsed: false, theme: "dark" });
  const interrupt = await send(true);
  const stopped = await call("session:abort", { sessionId: dest });
  assert.deepEqual(stopped.restored, []);
  await wait(async () => (await snapshot()).audit.some((e) => e.deliveryId === interrupt && e.detail.includes("recipient interrupted")), "interrupt");
  assert.equal(received().length, count);
  console.log("Interrupting removes the pending steer without putting it into a user draft.");
  const restart = await send();
  const before = driver();
  await call("session:applyMounts", { sessionId: dest, interrupt: false });
  assert.equal((await status(dest)).pendingMountChange, true);
  await finish(restart);
  assert.notEqual(driver(), before);
  console.log("Unchanged permissions survived a deferred restart with one delivery.");
  const mcpReview = await send();
  const prior = received().length;
  const [service] = await call("mcp:change", {
    profileId,
    action: {
      type: "save",
      draft: { ...server, name: "docs", kind: "session", enabled: true, timeout: 10, cwd: "", url: "", templateId: "standard" },
      values: {},
    },
  });
  writeFileSync(release, "done");
  await wait(async () => (await snapshot()).inbox[0]?.reviewId || received().length > prior, "MCP review or delivery", 60000);
  await wait(
    async () => {
      const s = await status(dest);
      return (
        !s.pendingMountChange && !s.workInProgress && s.driver === "shared" && (await call("session:mcp", { sessionId: dest })).includes("mcp__docs__ping")
      );
    },
    "recipient tool",
    60000,
  );
  assert.deepEqual(await call("session:mcp", { sessionId: source }), []);
  checkBehavior("queued-mcp-review", [!!(await snapshot()).inbox[0]?.reviewId, received().length - prior], [true, 0]);
  const oldReview = (await snapshot()).inbox[0].reviewId;
  const [updated] = await call("mcp:change", { profileId, action: { type: "save", edit: service, draft: { ...service, timeout: 15 }, values: {} } });
  await wait(async () => (await snapshot()).inbox[0]?.reviewId !== oldReview, "review invalidated on revision");
  await action("Review", "Approve once");
  await wait(async () => (await snapshot()).audit.some((e) => e.deliveryId === mcpReview && e.detail === "Delivered"), "approved after MCP change");
  await settled(dest);
  assert.equal(received().length, prior + 1);
  await call("mcp:change", { profileId, action: { type: "remove", id: updated.id, revision: updated.revision } });
  const review = await send();
  const folder = join(test.dir, "shared");
  mkdirSync(folder);
  await call("grants:add", { sessionId: dest, hostPath: folder, mode: "ro" });
  const previous = received().length;
  writeFileSync(release, "done");
  await wait(async () => (await snapshot()).inbox[0]?.reviewId, "review after folder change", 60000);
  assert.equal(received().length, previous);
  await action("Review", "Approve once");
  await wait(async () => (await snapshot()).audit.some((e) => e.deliveryId === review && e.detail === "Delivered"), "approved delivery");
  await settled(dest);
  assert.equal(received().length, previous + 1);
  assert.deepEqual(errors, []);
  console.log("A new folder requires approval before the queued message can reach the recipient.");
} catch (error) {
  console.error(error.message, errors, JSON.stringify((await snapshot()).audit.slice(0, 4)));
  console.error((await page.locator("body").innerText()).slice(-800));
  throw error;
} finally {
  await test.cleanup(app);
}

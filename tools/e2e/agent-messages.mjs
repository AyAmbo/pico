// Exercise two real pi processes. Keep the receiver inside a tool until the sender finishes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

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
  dest = (await call("sessions:create", { title: "Agent One" })).id;
  source = (await call("sessions:create", { title: "Agent Two" })).id;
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

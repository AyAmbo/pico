import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL });
const { app, page } = await launch(installation, process.argv[2]);
const call = (k, v) => page.evaluate(([a, b]) => window.pico.invoke(a, b), [k, v]);
const profileId = "p1personal";
const edit = (change) => call("pico:change", { profileId, change });
const file = (s, path) => join(data, "profiles/personal/sessions", s, path);
function history(s) {
  const transcript = JSON.parse(readFileSync(file(s, "session.json"), "utf8")).activeTranscript;
  return transcript ? readFileSync(file(s, "pi/" + transcript), "utf8") : "";
}
const status = async (id) => (await call("sessions:list")).find((s) => s.id === id);
const wait = async (f, label, ms = 20000) => {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (await f()) return;
    await sleep(100);
  }
  throw Error(label);
};
const settled = (id) => wait(async () => ["finished", "idle", "interrupted"].includes((await status(id))?.status), "settle " + id, 50000);
const select = async (id) =>
  page
    .locator('[data-session="' + id + '"]')
    .first()
    .click({ timeout: 8000 });
const shot = async (n) => {
  if (process.env.PICO_REVIEW_DIR) {
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(process.env.PICO_REVIEW_DIR, n + ".png"), Buffer.from(png, "base64"));
  }
};
const prompt = async (id, text) => {
  await call("session:prompt", { sessionId: id, text });
  await wait(async () => history(id).includes(text), "prompt " + text);
  await settled(id);
  await sleep(200);
};
const errors = [];
page.on("pageerror", (err) => {
  errors.push(err.message);
  console.error("PAGE", err.message);
});
page.setDefaultTimeout(10000);
async function layout(name) {
  for (const [w, h, uiScale, sidebarWidth, theme] of [
    [1004, 890, 1, 520, "light"],
    [1280, 920, 1.4, 288, "dark"],
    [1200, 900, 2, 288, "light"],
    [1400, 920, 1, 288, "dark"],
  ]) {
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]);
    await call("app:setSettings", { uiScale, sidebarWidth, sidebarCollapsed: uiScale === 2, theme });
    await sleep(350);
    const bad = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          ".side-chat,.side-title,.side-footer,.side-input,.side-scroll,.session-panes,.perm-section,.perm-toolbar,.perm-row,.s-tabs,.s-head,.s-head-actions,.view-scroll,.segmented,.group-head,.s-body,.pico-heading,.pico-rule,.session-requests,.chat-inner",
        ),
      ]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
    );
    await shot(name + "-" + w + "-" + uiScale);
    assert.deepEqual(bad, [], name + " overflows at " + uiScale + " " + JSON.stringify(bad));
  }
}
let a, b;
try {
  a = (await call("sessions:create", { title: "Review screenshots" })).id;
  b = (await call("sessions:create", { title: "Data model" })).id;
  await select(a);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await settled(a);
  await prompt(a, "Show pico tools");
  assert.match(history(a), /Active tools = \. No guide/);
  console.log("Defaults add no pico tools or reminders.");
  await page.getByRole("button", { name: "More new-session options" }).click();
  await page.getByText("New group…", { exact: true }).click();
  await page.getByLabel("Group name").fill("Website redesign");
  await page.getByRole("button", { name: "Create group" }).click();
  await wait(async () => (await call("pico:get")).groups.length, "new group");
  const group = (await call("pico:get")).groups[0];
  for (const sessionId of [a, b]) await edit({ kind: "move", id: group.id, sessionId });
  await page.getByRole("button", { name: "Permissions", exact: true }).click();
  await page.getByRole("radio", { name: "Pico", exact: true }).click();
  await page.getByText("Agent awareness", { exact: true }).click();
  await page.getByRole("switch", { name: "Read-only session guide" }).click();
  await page.getByRole("switch", { name: "Short reminder" }).click();
  await page.getByRole("radiogroup", { name: "Inspect this session" }).getByText("Allow").click();
  await wait(async () => !!(await call("pico:get")).overrides[a]?.reminder, "enable reminder");
  assert.ok(existsSync(file(a, "policy/info/README.md")));
  const rule = { target: "same", discover: "allow", read: "allow", send: "allow", manage: "deny" };
  const patch = { guide: true, reminder: true, info: "allow", idle: "ask", rules: [rule] };
  for (const sessionId of [a, b]) await edit({ kind: "policy", sessionId, patch });
  await page.getByText("Preview additional instructions", { exact: true }).click();
  await page.locator(".pico-note pre").filter({ hasText: "Save work" }).waitFor();
  await page.getByText("Preview additional instructions", { exact: true }).click();
  await page.getByText("Other sessions", { exact: true }).click();
  await sleep(200);
  await shot("permissions");
  await layout("permissions");
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  const before = await call("pico:preview", { profileId, sessionId: a });
  assert.match(before, /README/);
  await edit({ kind: "policy", sessionId: a, patch: { disabled: true } });
  assert.equal(await call("pico:preview", { profileId, sessionId: a }), "");
  assert.equal(existsSync(file(a, "policy/info/README.md")), false);
  await prompt(a, "Show pico tools disabled");
  assert.equal(history(a).split("Active tools = . No guide.").length, 3);
  await edit({ kind: "policy", sessionId: a, patch: { disabled: false } });
  await prompt(a, "Show pico tools again");
  assert.match(history(a), /Active tools = pico_[^.]*\. Guide linked/);
  await prompt(a, "Show session guide");
  assert.match(history(a), /pico session guide/);
  await prompt(a, "Report environment");
  assert.match(history(a), /workspaceMode/);
  await prompt(a, "List coworkers");
  assert.ok(history(a).includes(b));
  console.log("Agent awareness, guide and scoped discovery passed.");
  await call("session:prompt", { sessionId: a, text: "Keep this worker alive" });
  await wait(async () => (await status(a)).status === "waiting", "approval card");
  await page
    .locator(".dialog")
    .getByRole("button", { name: /yes|confirm|ok|allow/i })
    .first()
    .click();
  await settled(a);
  assert.equal((await status(a)).containerOverride.idleStopMinutes, 0);
  const entry = (await call("pico:get")).audit.find((e) => e.action === "idle");
  assert.equal(entry.approval, "once");
  await edit({ kind: "undoIdle", sessionId: a, at: entry.at });
  assert.equal((await status(a)).containerOverride.idleStopMinutes, entry.undoIdle.from);
  await edit({ kind: "policy", sessionId: a, patch: { idle: "allow" } });
  await prompt(a, "Hold for this job");
  assert.ok((await status(a)).idleHold.until > Date.now());
  await call("session:releaseHold", { sessionId: a });
  assert.ok(!(await status(a)).idleHold);
  await call("session:start", { sessionId: b });
  await settled(b);
  await call("session:modelAccess", { sessionId: a, access: { mode: "selected", additional: ["lan/devstral-small"] } });
  await call("session:prompt", { sessionId: a, text: "Check all screenshots" });
  await wait(async () => (await call("side:activity", { sessionId: a })).tools.length, "tool started");
  const pid = () => JSON.parse(readFileSync(file(a, "state/bridge.json"), "utf8")).driverId;
  const driver = pid();
  const composer = page.locator(".composer textarea");
  await composer.fill("@Data");
  await page
    .getByRole("option", { name: /Data model/ })
    .first()
    .click();
  assert.ok((await composer.inputValue()).includes("pico://session/" + b));
  const draft = (await composer.inputValue()) + "Save the report when done.";
  await composer.press("End");
  await page.keyboard.insertText("Save the report when done.");
  await page.getByRole("button", { name: "Side chat", exact: true }).click();
  const side = page.locator(".side-chat");
  await side.locator("select[aria-label='Side chat model']").selectOption("lan/devstral-small");
  const input = side.getByLabel("Side question", { exact: true });
  await input.fill("Is it stuck?");
  await input.press("Enter");
  await side.locator(".side-answer").waitFor();
  await shot("side");
  await side
    .getByText(/Live activity ·/)
    .first()
    .click();
  await side.getByRole("button", { name: "Notify on output" }).click();
  await wait(async () => (await call("side:activity", { sessionId: a })).watch === "output", "attach tool alert");
  await side
    .getByText(/Live activity ·/)
    .first()
    .click();
  assert.ok((await side.textContent()).includes("screenshot 28"));
  assert.equal((await status(a)).status, "running");
  assert.equal(pid(), driver);
  assert.ok(!history(a).includes("Is it stuck?"));
  await layout("side");
  await page.locator(".chat-scroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  assert.equal(await page.locator(".side-tool").count(), 0);
  await page.locator(".working-time").waitFor();
  await page.locator(".running-time").last().waitFor();
  await sleep(250);
  await shot("side-live");
  await input.fill("Look up the main agent");
  await input.press("Enter");
  await side.getByText(/Looked up parent/).waitFor();
  const diag = await call("side:activity", { sessionId: a, sample: true });
  assert.ok(diag.usage && diag.traffic && diag.processes, "Missing Podman diagnostics: " + JSON.stringify(diag));
  await input.fill("slow question");
  await input.press("Enter");
  await side.getByLabel("Cancel side question").click();
  await input.press("Escape");
  assert.equal((await status(a)).status, "running");
  assert.equal(await composer.inputValue(), draft);
  await page.getByRole("radio", { name: "Terminal", exact: true }).click();
  await page.getByRole("button", { name: "Side chat", exact: true }).click();
  await side.locator(".side-answer").first().waitFor();
  await side.getByText("Add to main draft").first().click();
  await wait(async () => (await composer.inputValue()).includes("screenshot 28"), "draft insertion");
  assert.ok((await composer.inputValue()).includes("Save the report"));
  assert.equal(pid(), driver);
  console.log("Live side question, second model, cancellation, terminal, draft and active parent verified.");
  await page.getByLabel("Close side chat").click();
  await call("session:abort", { sessionId: a });
  await settled(a);
  // Return both peers to the same authority before the allow-without-review case.
  await call("session:modelAccess", { sessionId: a, access: { mode: "current", additional: [] } });
  await edit({ kind: "policy", sessionId: a, patch: { idle: "allow" } });
  await edit({ kind: "policy", sessionId: b, patch: { idle: "allow" } });
  await call("container:setOverride", { sessionId: b, override: { idleStopMinutes: 0 } });
  await settled(b);
  await prompt(a, "Ask coworker " + b);
  await wait(() => history(b).includes("Check the data model."), "agent message", 10000);
  await settled(b);
  assert.ok(!history(b).includes("Is it stuck?"));
  await prompt(b, "Distinct coworker answer");
  await prompt(a, "Read coworker " + b);
  assert.ok(history(a).includes("Distinct coworker answer"));
  await edit({ kind: "policy", sessionId: a, patch: { rules: [{ ...rule, manage: "allow" }] } });
  await prompt(a, "Manage coworker " + b);
  assert.equal((await status(b)).containerOverride.idleStopMinutes, 7);
  await edit({ kind: "move", sessionId: b, id: null });
  await prompt(a, "List coworkers");
  assert.equal((await call("pico:get")).groups[0].members.length, 1);
  await prompt(a, "Read coworker " + b);
  assert.ok(history(a).includes("Session unavailable or permission denied."));
  await page.getByRole("radio", { name: "Terminal", exact: true }).click();
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("/btw Are we done?");
  await page.keyboard.press("Enter");
  await wait(async () => (await input.isVisible()) && (await input.inputValue()).endsWith("Are we done?"), "terminal side draft", 6000);
  assert.equal(await input.inputValue(), "slow question\n\nAre we done?", "An incoming draft must keep the cancelled side question");
  await side.locator("select[aria-label='Side chat model']").selectOption("");
  await input.fill("");
  await input.press("Escape");
  assert.ok(!history(a).includes("Are we done?"));
  await page.getByRole("radio", { name: "Chat", exact: true }).click();
  await composer.fill("/side Do you see the session?");
  await composer.press("Enter");
  await side.getByText("A separate side answer.").waitFor();
  assert.ok(!history(a).includes("Do you see the session?"));
  await side.getByLabel("Promote side chat").click();
  await wait(async () => (await call("sessions:list")).length === 3, "promote side chat");
  assert.equal((await call("side:chat", { sessionId: a, profileId, action: { kind: "list" } })).chats.length, 2);
  const promoted = (await call("sessions:list")).find((s) => s.id !== a && s.id !== b).id;
  await page.locator(".container-status").filter({ hasText: "No container" }).waitFor();
  assert.equal((await status(promoted)).status, "stopped");
  await wait(() => history(promoted).includes("A separate side answer."), "open promoted history");
  assert.ok(!history(promoted).includes("Is it stuck?"));

  assert.deepEqual(errors, []);
  console.log("Cross-session delivery and group removal passed.");
} catch (err) {
  console.error(err.message, (await page.locator("body").innerText()).slice(-1400));
  if (a) console.error("History tail", history(a).slice(-1200));
  await shot("failure");
  throw err;
} finally {
  await installation.cleanup(app);
}

// Exercise the real interactive pi editor and chat while one Podman session is streaming.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const { data } = installation;
prepareDataDir(data, { mockUrl: process.env.MOCK_URL, extraProfiles: ["Test"] });
const profile = join(data, "profiles/personal");
// Both fixture models support independent reasoning in this test.
const configFile = join(profile, "agent/models.json");
const config = JSON.parse(readFileSync(configFile, "utf8"));
config.providers.lan.models[1].reasoning = true;
writeFileSync(configFile, JSON.stringify(config));
const extensions = join(profile, "agent/extensions");
mkdirSync(extensions, { recursive: true });
writeFileSync(
  join(extensions, "switch.ts"),
  `
export default function(pi) {
  let count = 0;
  pi.registerCommand("view-screen", {handler: async (_, ctx) => {
    await ctx.ui.custom((_tui, _theme, _keys, done) => ({
      render: () => ["Shared custom terminal screen"],
      invalidate() {},
      handleInput: (key) => { if (key === "z") done(); }
    }));
  }});
  pi.registerCommand("other-model", {handler:async (_, ctx) => {
    const model = ctx.modelRegistry.find("lan","devstral-small");
    if (!model) return ctx.ui.notify("Model not approved");
    await pi.setModel(model);
  }});
  pi.registerCommand("count-views",{ handler:async(_args,ctx)=>{
    pi.appendEntry("test.views",{ count:++count });
    ctx.ui.notify("Extension count " + count);
  }});
  pi.registerCommand("ask-views",{handler:async(_args,ctx)=>{
    const text=await ctx.ui.input("Share this question");
    pi.appendEntry("test.input",{text});
  }});
}
`,
);
let { app, page } = await launch(installation, process.argv[2]);
const call = (key, params) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, params]);
const { id: sessionId } = await call("sessions:create", { title: "Shared session" });
const dir = join(profile, "sessions", sessionId);
const status = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
const bridge = () => JSON.parse(readFileSync(join(dir, "state/bridge.json"), "utf8"));
const history = () =>
  readFileSync(join(dir, "pi", JSON.parse(readFileSync(join(dir, "session.json"), "utf8")).activeTranscript), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const wait = async (test, label, timeout = 20000) => {
  const until = Date.now() + timeout;
  do {
    if (await test()) return;
    await sleep(80);
  } while (Date.now() < until);
  throw new Error(label + " " + JSON.stringify(await status()));
};
let term = page.locator(".xterm-rows");
const visible = async (text) => ((await term.textContent()) ?? "").replaceAll("\u00a0", " ").includes(text);
let composer = page.locator(".composer textarea");
const select = async (name) => page.locator(".segmented button").filter({ hasText: name }).click();
const send = async (text, key = "Enter") => {
  await composer.fill(text);
  await composer.press(key);
};
const terminalSend = async (text) => {
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
};
try {
  await page.locator(".s-item").filter({ hasText: "Shared session" }).first().click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await wait(async () => (await status()).status === "idle", "startup", 50000);
  await call("session:setModel", { sessionId, provider: "lan", modelId: "devstral-small" });
  await call("session:setThinking", { sessionId, level: "high" });
  const saved = () => JSON.parse(readFileSync(join(dir, "session.json"), "utf8")).initialSelection;
  const verify = async () => {
    assert.deepEqual(saved(), { provider: "lan", modelId: "devstral-small", thinkingLevel: "high" });
    const { live } = await call("session:open", { sessionId });
    assert.equal(live.model.id, "devstral-small");
    assert.equal(live.thinkingLevel, "high");
  };
  await verify();
  for (const name of ["Files", "Access", "Conversation"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await verify();
  }
  const docs = join(installation.dir, "docs");
  mkdirSync(docs);
  await call("grants:add", { sessionId, hostPath: docs, mode: "ro" });
  await call("container:setOverride", { sessionId, override: { idleStopMinutes: 15 } });
  await call("session:restartRuntime", { sessionId });
  await wait(async () => (await status()).status === "idle", "fresh model restart", 50000);
  await verify();
  await call("profiles:activate", { id: "p2test" });
  await call("profiles:activate", { id: "p1personal" });
  await call("session:start", { sessionId });
  await verify();
  await app.close();
  ({ app, page } = await launch(installation, process.argv[2]));
  await page.locator(".s-item").filter({ hasText: "Shared session" }).first().click();
  await call("session:start", { sessionId });
  await verify();
  assert.equal(JSON.parse(readFileSync(join(profile, "agent/settings.json"), "utf8")).defaultThinkingLevel, "medium");
  await call("session:setModel", { sessionId, provider: "lan", modelId: "qwen3-coder-30b" });
  await call("session:setThinking", { sessionId, level: "medium" });
  console.log("Fresh selection survived tab changes, a grant, container settings, runtime restart, profile switch and app restart.");
  term = page.locator(".xterm-rows");
  composer = page.locator(".composer textarea");
  const original = bridge();
  const sameSession = () => {
    const now = bridge();
    for (const key of ["pid", "driverId", "sessionFile"]) assert.equal(now[key], original[key], key);
  };
  await send("/count-views");
  await wait(() => history().some((e) => e.customType === "test.views"), "chat extension");
  await send("Count slowly from chat");
  await page
    .getByText(/Counting slowly/)
    .first()
    .waitFor({ timeout: 20000 });
  await composer.fill("unfinished chat text");
  await select("Terminal");
  await wait(() => visible("Counting slowly"), "Missing live answer in terminal", 4000);
  assert.equal((await status()).status, "running");
  await page.keyboard.type("unfinished terminal text");
  await page.keyboard.press("Control+j");
  await composer.waitFor({ timeout: 3000 });
  assert.equal(await composer.inputValue(), "unfinished chat text");
  await composer.fill("");
  await composer.press("Control+j");
  await wait(() => visible("unfinished terminal text"), "Terminal draft disappeared", 3000);
  await page.keyboard.press("Control+u");
  await terminalSend("please run a tool");
  await select("Chat");
  await page.locator(".queue-chip").filter({ hasText: "please run a tool" }).waitFor({ timeout: 3000 });
  sameSession();
  console.log("Both drafts survived Ctrl+J. Live terminal steering reached the chat queue.");
  await wait(async () => (await status()).status === "finished", "steering");
  assert.ok(history().some((e) => e.message?.role === "toolResult" && !e.message.isError));
  assert.equal(history().filter((e) => e.message?.role === "user").length, 2);
  await select("Terminal");
  await terminalSend("/count-views");
  await wait(() => history().filter((e) => e.customType === "test.views").length === 2, "terminal extension");
  assert.deepEqual(
    history()
      .filter((e) => e.customType === "test.views")
      .map((e) => e.data.count),
    [1, 2],
  );
  await terminalSend("Count slowly from terminal");
  await wait(async () => (await status()).status === "running", "terminal submit");
  await select("Chat");
  await wait(
    () =>
      page
        .locator(".chat")
        .innerText()
        .then((s) => s.split("Counting slowly").length > 2),
    "Second answer not streaming",
    4500,
  );
  await send("next request", "Alt+Enter");
  const follow = page.locator(".queue-chip.follow");
  await follow.waitFor({ timeout: 3000 });
  await follow.click();
  await page.getByLabel("Queued text").fill("next request edited");
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  await follow.filter({ hasText: "next request edited" }).waitFor({ timeout: 3000 });
  await select("Terminal");
  await wait(() => visible("next request edited"), "Follow-up not visible in pi", 3500);
  await select("Chat");
  await wait(async () => (await status()).status === "finished", "follow-up");
  assert.equal(history().filter((e) => e.message?.role === "user").length, 4);
  sameSession();
  console.log("One extension instance, live terminal-to-chat events, chat follow-up and uninterrupted answers.");
  await call("policy:setOverride", { sessionId, override: { ...(await status()).policyOverride, tools: { bash: "ask" } } });
  const priorTools = await page.locator(".tool-head").count();
  await send("please run another tool");
  const approval = page.locator(".dock-card.approval");
  await approval.waitFor({ timeout: 15000 });
  assert.equal(saved(), undefined);
  await page.locator(".working-time").filter({ hasText: "Waiting for input" }).waitFor({ timeout: 4000 });
  assert.equal(await page.locator(".tool-head").count(), priorTools + 1, "One card per live tool");
  await select("Terminal");
  assert.equal(await approval.count(), 1);
  assert.equal((await status()).status, "waiting");
  await approval.getByText("Allow once", { exact: true }).click();
  await wait(async () => (await status()).status === "finished", "approval");
  assert.equal(history().filter((e) => e.message?.role === "toolResult" && !e.message.isError).length, 2);
  assert.ok(Object.values((await call("session:open", { sessionId })).live.turnBreaks ?? {}).some((p) => p.waitingMs > 0));
  await terminalSend("/ask-views");
  const input = page.getByRole("dialog", { name: "Share this question" }).locator("input");
  await input.fill("typed in terminal");
  await select("Chat");
  assert.equal(await input.inputValue(), "typed in terminal");
  await input.press("Enter");
  await wait(() => history().some((e) => e.customType === "test.input" && e.data.text === "typed in terminal"), "shared prompt");
  sameSession();
  console.log("A single approval and extension form stayed available across views.");
  await send("Count slowly and stop");
  await wait(async () => (await status()).status === "running", "start before abort");
  await select("Terminal");
  await page.getByRole("button", { name: "Stop agent", exact: true }).click({ timeout: 3000 });
  await wait(async () => (await status()).status === "interrupted", "abort");
  await select("Chat");
  sameSession();
  console.log("Explicit Stop interrupted the turn without restarting pi.");
  await send("/view-screen");
  await page.getByRole("button", { name: "Show terminal", exact: true }).click({ timeout: 5000 });
  await wait(() => visible("Shared custom terminal screen"), "Custom component missing", 3000);
  await page.keyboard.press("Control+j");
  await page.getByRole("button", { name: "Show terminal", exact: true }).click({ timeout: 3000 });
  await wait(() => visible("Shared custom terminal screen"), "Custom screen was discarded", 3000);
  await page.keyboard.press("z");
  await wait(async () => (await status()).status !== "waiting", "Custom component did not close");
  await terminalSend("/other-model");
  await wait(() => visible("Model not approved"), "The extension could select a model without approval");
  await call("session:modelAccess", { sessionId, access: { mode: "selected", additional: ["lan/devstral-small"] } });
  await terminalSend("/other-model");
  await wait(async () => (await page.locator(".model-pill").innerText()).includes("Devstral"), "Model change did not reach chat", 5000);
  sameSession();
  console.log("The live extension screen survived switching and its model selection reached the header.");
  await terminalSend("/new");
  await wait(() => visible("New session started"), "pi could not create a new transcript");
  await wait(() => bridge().sessionFile !== original.sessionFile, "Transcript did not change");
  assert.equal(bridge().driverId, original.driverId);
  await select("Chat");
  await send("First message after new");
  await wait(
    () => existsSync(join(dir, "pi", bridge().sessionFile.split("/").at(-1))) && history().some((e) => e.message?.role === "user"),
    "New session lost input",
  );
  await wait(async () => (await status()).status === "finished", "New run did not finish");
  assert.equal(history().filter((e) => e.message?.role === "user").length, 1);
  assert.equal(bridge().driverId, original.driverId);
  console.log("A genuine /new replaced the transcript and kept both views connected.");
  await select("Terminal");
  await terminalSend("!sleep 3 && echo preserved-shell");
  await wait(async () => (await status()).shellActive, "Silent terminal command was not tracked");
  await select("Chat");
  assert.ok((await status()).workInProgress);
  await call("sessions:restartRunning");
  await wait(async () => (await status()).pendingMountChange, "Missing deferred restart");
  assert.equal(bridge().driverId, original.driverId);
  await wait(() => history().some((e) => e.message?.role === "bashExecution" && e.message.output?.includes("preserved-shell")), "Terminal shell result lost");
  await wait(() => bridge().driverId !== original.driverId, "Idle restart did not apply after shell");
  console.log("A quiet terminal command survived an idle restart request and switching back to Chat.");
} catch (error) {
  console.error("Screen", (await page.locator("body").innerText()).slice(-1400));
  console.error("Status", await status());
  throw error;
} finally {
  await installation.cleanup(app);
}

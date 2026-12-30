// Run with tools/mock-llm/server.mjs and Podman. Pass an optional AppImage to test the packaged app.
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright-core";
import { prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const mockUrl = process.env.MOCK_URL;
if (!mockUrl) throw new Error("Set MOCK_URL to the mock server URL reachable from Podman.");
const installation = testInstallation();
const data = installation.data;
prepareDataDir(data, { mockUrl });
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const appImage = process.argv[2] && resolve(process.argv[2]);
const app = await electron.launch({
  executablePath: appImage,
  args: appImage ? (process.getuid() === 0 ? ["--no-sandbox"] : []) : [resolve("out/main/index.js"), "--no-sandbox"],
  env: { ...installation.env, PICO_DATA_DIR: data, APPIMAGE_EXTRACT_AND_RUN: "1", TMPDIR: installation.dir },
  timeout: 120_000,
});
try {
  const page = await app.firstWindow();
  await page.waitForSelector(".app", { timeout: 60_000 });
  const home = await testRecovery(page);
  await testScreenshots(home);
  await testFailedSend(home);
} finally {
  await installation.cleanup(app);
}

async function testRecovery(page) {
  const call = (c, p) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [c, p]);
  const { id: sessionId } = await call("sessions:create", { title: "Black window check" });
  const dir = join(data, "profiles/personal/sessions", sessionId);
  const records = () =>
    readFileSync(join(dir, "pi", read(join(dir, "session.json")).activeTranscript), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
  await page.locator(".s-item").filter({ hasText: "Black window check" }).first().click();
  await page.locator(".composer textarea").fill("Count slowly");
  await page.locator(".composer textarea").press("Enter");
  await page
    .getByText(/Counting slowly/)
    .first()
    .waitFor({ timeout: 40000 });
  await page.locator(".composer textarea").fill("Unsent draft");
  assert.equal((await call("sessions:list"))[0].status, "running");

  const old = read(join(dir, "state/bridge.json")).driverId;
  async function replace(action) {
    const next = app.waitForEvent("window", { timeout: 25000 });
    await action();
    const window = await next;
    await window.waitForSelector(".app", { timeout: 12000 });
    return window;
  }
  const crash = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  const recovered = await replace(crash);
  await recovered
    .getByText(/Counting slowly/)
    .first()
    .waitFor({ timeout: 5000 });
  assert.equal(await recovered.locator(".composer textarea").inputValue(), "Unsent draft");
  assert.equal(await recovered.evaluate(async () => (await window.pico.invoke("sessions:list"))[0].status), "running");

  const revived = await replace(() =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.focus();
      win.webContents.sendInputEvent({ type: "keyDown", keyCode: "R", modifiers: ["control", "shift"] });
    }),
  );
  await revived
    .getByText(/Counting slowly/)
    .first()
    .waitFor({ timeout: 5000 });
  assert.equal(await revived.locator(".composer textarea").inputValue(), "Unsent draft");
  console.log("A renderer crash and Ctrl+Shift+R both restored the streaming turn and draft");
  for (let i = 0; i < 180 && !records().some((e) => e.message?.role === "assistant"); i++) await sleep(100);
  assert.equal(read(join(dir, "state/bridge.json")).driverId, old);
  assert.equal(records().filter((e) => e.message?.role === "user").length, 1);
  assert.equal(records().filter((e) => e.message?.role === "assistant").length, 1);
  assert.equal(records().at(-1)?.message?.stopReason, "stop");
  await revived
    .getByText(/199, 200/)
    .first()
    .waitFor({ timeout: 4000 });
  // A stalled event loop can leave a window on screen with no crash event.
  // Select Reopen in the native dialog, without touching the host desktop.
  const unstuck = await replace(() =>
    app.evaluate(({ BrowserWindow, dialog }) => {
      const original = dialog.showMessageBox;
      dialog.showMessageBox = async (_win, options) => {
        dialog.showMessageBox = original;
        if (options.buttons[0] !== "Reopen window") throw new Error("Unexpected dialog");
        return { response: 0 };
      };
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      void wc.executeJavaScript("(() => { const end = performance.now() + 22000; while (performance.now() < end) {} })()").catch(() => undefined);
    }),
  );
  await unstuck
    .getByText(/199, 200/)
    .first()
    .waitFor({ timeout: 5000 });
  assert.match(readFileSync(join(data, "logs/pico.log"), "utf8"), /\[window\] Window stopped responding/);
  assert.equal(await unstuck.locator(".composer textarea").inputValue(), "Unsent draft");
  const home = await replace(crash);
  await home.locator(".s-item").filter({ hasText: "Black window check" }).first().waitFor();
  await home.getByText("Window restored").first().waitFor();
  assert.equal(await home.locator(".composer textarea").count(), 0);
  assert.equal(read(join(dir, "state/bridge.json")).driverId, old);
  assert.match(readFileSync(join(data, "logs/pico.log"), "utf8"), /\[window\] Renderer exited/);
  console.log("A freeze reopened the session and a second crash returned to home with the same pi connection");
  return home;
}

async function testScreenshots(page) {
  const call = (c, p) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [c, p]);
  await call("app:setSettings", { chatDisplay: "detailed" });
  const { id: sessionId } = await call("sessions:create", { title: "Screenshot history" });
  const dir = join(data, "profiles/personal/sessions", sessionId);

  const file = join(dir, "pi", "shots.jsonl");
  const png = readFileSync("docs/screenshots/sidebar-states.png").toString("base64");
  const timestamp = new Date().toISOString();
  const write = (o) => appendFileSync(file, JSON.stringify({ ...o, timestamp }) + "\n");
  write({ type: "session", version: 3, id: sessionId, cwd: "/workspace" });
  write({ type: "model_change", id: "m1", parentId: null, provider: "lan", modelId: "qwen3-coder-30b" });
  write({ type: "thinking_level_change", id: "t1", parentId: "m1", thinkingLevel: "medium" });
  write({
    type: "message",
    id: "prompt",
    parentId: "t1",
    message: {
      role: "user",
      timestamp: 700000,
      content: [
        { type: "text", text: "Inspect" },
        { type: "image", mimeType: "image/png", data: png },
      ],
    },
  });
  for (let i = 0; i < 120; i++) {
    const toolCallId = "read" + i;
    write({
      type: "message",
      id: "a" + i,
      parentId: i ? "r" + (i - 1) : "prompt",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: toolCallId, name: "read", arguments: { path: "shot" + i + ".png" } }],
        timestamp: i * 1000,
      },
    });
    write({
      type: "message",
      id: "r" + i,
      parentId: "a" + i,
      message: {
        role: "toolResult",
        toolCallId,
        toolName: "read",
        isError: false,
        timestamp: i * 1000 + 100,
        content: [
          { type: "text", text: "Image" },
          { type: "image", mimeType: "image/png", data: i === 119 ? "data:image/png;base64," + png : png },
          ...(i === 119 ? [{ type: "image", mimeType: "image/png", data: "YmFk" }] : []),
        ],
      },
    });
  }
  const bytes = await page.evaluate(async (id) => {
    const snap = await window.pico.invoke("session:open", { sessionId: id });
    return JSON.stringify(snap).length;
  }, sessionId);
  assert.ok(bytes < 200_000, "Collapsed tools must not send image data to the window");
  console.log("120 screenshots", statSync(file).size, "bytes on disk,", bytes, "bytes in the initial snapshot");
  await page.locator(".s-item").filter({ hasText: "Screenshot history" }).first().click();
  await page.locator(".tool-head").last().click();
  await page.getByText("Invalid or unsupported image").waitFor({ timeout: 5000 });
  await page.getByRole("button", { name: "Retry preview" }).click();
  await page.getByText("Invalid or unsupported image").waitFor({ timeout: 5000 });
  const thumb = page.getByRole("button", { name: "Enlarge tool output" });
  await thumb.waitFor({ timeout: 6000 });
  assert.equal((await thumb.locator("img").getAttribute("src")) === "data:image/png;base64," + png, true);
  await thumb.click();
  const stage = page.locator(".chat-image-stage img");
  await stage.waitFor();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  assert.ok((await stage.getAttribute("style")).includes("1.25"));
  await stage.evaluate((el) => el.decode());
  assert.ok(await stage.evaluate((el) => el.naturalWidth > 0));
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await page.locator(".chat-scroll").evaluate((el) => (el.scrollTop = 0));
  await page.locator(".user-text").first().scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Enlarge attachment" }).waitFor({ timeout: 5000 });
  await thumb.waitFor({ state: "detached", timeout: 5000 });
  console.log("Offscreen screenshot released");
  await page.getByRole("button", { name: "Edit message", exact: true }).first().click();
  await page.locator(".user-edit textarea").fill("Inspect once more");
  await page.getByRole("button", { name: "Save & send" }).click();
  await page
    .getByText(/Inspect once more/)
    .first()
    .waitFor({ timeout: 15000 })
    .catch(async (err) => {
      console.error(
        "Could not resend",
        (await call("sessions:list")).find((s) => s.id === sessionId),
        (await page.locator("body").innerText()).slice(-800),
      );
      throw err;
    });

  let lastUser;
  for (let n = 0; n < 50; n++) {
    const lines = readFileSync(file, "utf8").trim().split("\n").reverse();
    for (const line of lines) {
      if (!line.includes('"user"')) continue;
      const entry = JSON.parse(line);
      if (entry.message?.role === "user") {
        lastUser = entry;
        break;
      }
    }
    if (lastUser.id !== "prompt") break;
    await sleep(100);
  }
  assert.notEqual(lastUser.id, "prompt");
  assert.equal(
    lastUser.message.content.some((b) => b.data === png),
    true,
  );
  console.log("Edit and resend kept the original attachment");
}

// Last check in this disposable process. Hold the request while the next draft is edited.
async function testFailedSend(page) {
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("session:prompt");
    ipcMain.handle("session:prompt", async () => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      throw new Error("Simulated send failure");
    });
  });
  const composer = page.locator(".composer textarea");
  const file = page.locator(".composer input[type=file]");
  await composer.fill("First draft");
  await file.setInputFiles("docs/screenshots/chat.png");
  await page.locator(".composer .attachment-x").first().waitFor();
  await composer.press("Enter");
  await composer.fill("Second draft");
  await file.setInputFiles("docs/screenshots/files.png");
  await page.waitForFunction(() => document.querySelector(".composer textarea").value === "First draft\nSecond draft");
  await page.locator(".composer .attachment-x").nth(1).waitFor();
  await composer.press("Enter");
  await page.getByRole("button", { name: "Files", exact: true }).click();
  await page.locator(".files").waitFor();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".composer textarea")?.value === "First draft\nSecond draft");
  await page.locator(".composer .attachment-x").nth(1).waitFor();
  console.log("Delayed send failures preserved drafts and attachments across a tab change");
}

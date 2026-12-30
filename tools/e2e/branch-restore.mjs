// npm run build && xvfb-run -a node tools/e2e/branch-restore.mjs
// A real Podman session and the shared pi SDK runtime, with no model requests or external extensions.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch, prepareDataDir, testInstallation, sleep } from "./harness.mjs";

const installation = testInstallation();
const data = installation.data;
const profile = join(data, "profiles/personal");
prepareDataDir(data, { mockUrl: "http://127.0.0.1:1/v1" });
const extensions = join(profile, "agent/extensions");
mkdirSync(extensions, { recursive: true });
// Model the two behaviors of pi-permanent-context that triggered the regression:
// append state and a hidden message while idle, then append new state on navigation.
writeFileSync(
  join(extensions, "branch-test.ts"),
  `
  import { existsSync } from "node:fs";
  export default function (pi) {
    pi.registerCommand("remember", { handler: async () => {
      pi.appendEntry("test.state", { enabled: true });
      pi.sendMessage({ customType: "test.memory", content: "Remember", display: false }, { triggerTurn: false });
    }});
    pi.on("session_before_tree", () => existsSync("/workspace/veto") ? { cancel: true } : undefined);
    pi.on("session_tree", async () => {
      await new Promise(resolve => setTimeout(resolve, 300));
      pi.appendEntry("test.tree", {});
    });
  }
`,
);

const { app, page } = await launch(installation, process.argv[2]);
const call = (key, payload) => page.evaluate(([k, v]) => window.pico.invoke(k, v), [key, payload]);
const timestamp = new Date().toISOString();
const message = (id, parentId, role, content) => ({
  type: "message",
  id,
  parentId,
  timestamp,
  message:
    role === "user"
      ? { role, content, timestamp: Date.now() }
      : {
          role,
          content: [{ type: "text", text: content }],
          timestamp: Date.now(),
          provider: "lan",
          model: "qwen3-coder-30b",
          api: "openai-completions",
          stopReason: "stop",
          usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 3, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        },
});
const line = (record) => JSON.stringify(record) + "\n";
try {
  await call("policy:rescan");
  const { id: sessionId } = await call("sessions:create", { title: "Branch check" });
  const dir = join(profile, "sessions", sessionId);
  const file = join(dir, "pi", timestamp.replace(/[:.]/g, "-") + "_" + sessionId + ".jsonl");
  const transcript = () => readFileSync(file, "utf8");
  const last = () => JSON.parse(transcript().trim().split("\n").at(-1));
  const summary = async () => (await call("sessions:list")).find((s) => s.id === sessionId);
  const session = (command, args = {}) => call("session:" + command, { sessionId, ...args });
  const waitFor = async (test, label) => {
    for (let i = 0; i < 200; i++) {
      if (await test()) return;
      await sleep(100);
    }
    throw new Error(label + " " + JSON.stringify(await summary()));
  };
  writeFileSync(
    file,
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: "/workspace" },
      { type: "model_change", id: "m1", parentId: null, timestamp, provider: "lan", modelId: "qwen3-coder-30b" },
      { type: "thinking_level_change", id: "t1", parentId: "m1", timestamp, thinkingLevel: "medium" },
      message("u1", "t1", "user", "Hello"),
      message("a1", "u1", "assistant", "First response"),
    ]
      .map(line)
      .join(""),
  );
  await page.locator(".s-item").filter({ hasText: "Branch check" }).first().click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await waitFor(async () => (await summary()).status === "idle", "Initial chat did not start");
  for (const position of ["before", "at"]) {
    const fork = await session("fork", { entryId: "u1", position });
    const rows = readFileSync(join(profile, "sessions", fork.id, "pi", fork.activeTranscript), "utf8")
      .trim()
      .split("\n")
      .map((row) => JSON.parse(row));
    assert.equal(rows.at(-1).id, position === "before" ? "t1" : "u1");
    assert.equal(rows[0].type, "session");
  }
  console.log("Forks before and at the first prompt contain complete transcripts");
  assert.ok((await session("commands", { start: true })).some((c) => c.name === "remember"));
  await session("terminalCommand", { text: "/remember" });
  await waitFor(async () => last().customType === "test.memory" && (await summary()).leafId === last().id, "Missed idle terminal command");
  const memory = last();
  const original = transcript();
  assert.equal((await summary()).driver, "shared");
  await session("restartRuntime");
  assert.equal((await summary()).leafId, memory.id);
  assert.equal(transcript(), original);
  console.log("Idle extension state survived chat, terminal and a restart");

  for (const driver of ["first", "second"]) {
    await session("stop");
    const saved = last();
    appendFileSync(file, line(message("other" + driver, "u1", "assistant", "Other branch")));
    await session("start");
    assert.equal(last().customType, "test.tree");
    assert.equal(last().parentId, saved.type === "custom_message" ? saved.parentId : saved.id);
    assert.equal((await summary()).leafId, last().id);
  }
  console.log("Repeated starts waited for the final leaf after session_tree");

  writeFileSync(join(dir, "workspace/veto"), "");
  await assert.rejects(session("branch", { entryId: "u1" }), /cancelled/);
  await session("stop");
  const saved = last().id;
  appendFileSync(file, line(message("latest", "u1", "assistant", "Latest response")));
  const before = transcript();
  await assert.rejects(session("prompt", { text: "Must not be sent" }), /cancelled/);
  assert.equal((await summary()).leafId, saved);
  assert.equal((await session("open")).live.leafId, saved);
  assert.equal((await summary()).driver, "none");
  assert.equal(transcript(), before);
  const recover = page.getByRole("alert").getByRole("button", { name: "Open latest branch" });
  await recover.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal((await summary()).leafId, saved);
  await page.locator(".segmented button").filter({ hasText: "Terminal" }).click();
  await recover.click();
  await dialog.getByRole("button", { name: "Open latest branch" }).click();
  await waitFor(async () => (await summary()).status === "idle", "Recovery did not start chat");
  await page.getByText("Latest response", { exact: true }).first().waitFor();
  assert.equal((await summary()).leafId, "latest");
  await assert.rejects(session("recoverBranch"), /no longer/);
  await session("restartRuntime");
  assert.equal(transcript(), before);
  assert.equal((await summary()).leafId, "latest");
  console.log("A veto blocked input. Explicit recovery preserved history and did not resend the prompt");

  rmSync(join(dir, "workspace/veto"));
  const composer = page.locator(".composer textarea");
  await composer.fill("/tree");
  await composer.press("Enter");
  await dialog.waitFor();
  assert.equal(await dialog.getByText(/test\.state/).count(), 0);
  await dialog.getByRole("switch", { name: "Show extension states" }).click();
  await dialog.getByText(/test\.state · On/).click();
  await waitFor(async () => last().customType === "test.tree" && (await summary()).leafId === last().id, "Failed to select extension state");
  assert.equal(last().parentId, memory.parentId);
  assert.ok(transcript().startsWith(before));
  await session("stop");

  const blank = await call("sessions:create", { title: "Before first message" });
  const blankSession = { sessionId: blank.id };
  await call("session:terminalCommand", { ...blankSession, text: "/remember" });
  const blankFile = () => call("session:open", blankSession);
  await waitFor(async () => (await blankFile()).entries.at(-1)?.customType === "test.memory", "Command before first prompt was lost");
  const entry = (await blankFile()).entries.at(-1);
  await call("session:restartRuntime", blankSession);
  assert.equal((await blankFile()).live.leafId, entry.id);
  console.log("Extension checkpoints can be selected and commands survive even before the first prompt");
} finally {
  await installation.cleanup(app);
}

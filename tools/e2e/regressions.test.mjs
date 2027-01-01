import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { outcome } from "../quality/prove.mjs";
import { replay, summary } from "../mock-llm/replay.mjs";

test("the feature checklist, desktop suites and runner stay in sync", () => {
  const links = [...readFileSync("docs/REGRESSIONS.md", "utf8").matchAll(/\]\(\.\.\/((?:tools|scripts|tests)\/[^)]+)\)/g)].map((m) => m[1]);
  for (const path of links) assert.ok(existsSync(path), path);
  const automatic = readdirSync(import.meta.dirname).filter(
    (n) => n.endsWith(".mjs") && !n.endsWith(".test.mjs") && !["run.mjs", "smoke.mjs", "tour.mjs", "harness.mjs"].includes(n),
  );
  const tests = execFileSync(process.execPath, ["tools/e2e/run.mjs", "--list"], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual([...tests, "appimage-smoke"].map((n) => n + ".mjs").sort(), automatic.sort());
  for (const file of automatic) assert.ok(links.includes(join("tools/e2e", file)), file);
});

test("proof requires a single matching assertion and a complete candidate run", () => {
  const result = (line, status) => outcome({ stdout: line, status }, "fold");
  assert.equal(result("PICO_ASSERT fold fail", 1), "fail");
  assert.equal(result("PICO_ASSERT fold pass", 0), "pass");
  assert.equal(result("PICO_ASSERT fold pass", 1), "inconclusive");
  assert.equal(result("PICO_ASSERT other fail", 1), "inconclusive");
  assert.equal(result("PICO_ASSERT fold fail\nPICO_ASSERT fold pass", 1), "inconclusive");
  assert.equal(result("", 1), "inconclusive");
});

test("conversation replay follows tool calls, results and retries independently", () => {
  const prompt = "Compaction fixture overflow";
  const request = [{ role: "user", content: prompt }];
  const retry = [{ role: "user", content: summary }, ...request];
  const action = { role: "assistant", tool_calls: [{ id: "one", function: { name: "bash", arguments: JSON.stringify({ command: "echo resumed" }) } }] };
  const result = { role: "tool", tool_call_id: "one", content: "resumed" };
  assert.equal(replay(prompt, request).status, 400);
  assert.equal(replay(prompt, retry).name, "bash");
  assert.equal(replay(prompt, [...retry, action, result]).kind, "text");
  assert.equal(replay(prompt, retry).name, "bash");
  assert.equal(replay(prompt, [...retry, action, { ...result, content: "wrong" }]).kind, "error");
  assert.equal(replay(prompt, [...retry, action, { ...result, tool_call_id: "two" }]).kind, "error");
  assert.equal(replay(prompt, [...retry, result]).kind, "error");
  assert.equal(replay(prompt, [...retry, action, { ...result, content: "not resumed" }]).kind, "error");
  for (const args of ['{"command":"something else"}', "{", undefined]) {
    const wrong = { ...action, tool_calls: [{ id: "one", function: { name: "bash", arguments: args } }] };
    assert.equal(replay(prompt, [...retry, wrong, result]).kind, "error");
  }
  assert.equal(replay("toString", request), undefined);
});

test("replay rejects repeated IDs and a failed final tool", () => {
  const question = "Check the conversation views";
  const history = [{ role: "user", content: question }];
  const tool = (id, content) => {
    const step = replay(question, history);
    history.push(
      { role: "assistant", tool_calls: [{ id, function: { name: step.name, arguments: JSON.stringify(step.args) } }] },
      { role: "tool", tool_call_id: id, content },
    );
    return replay(question, history).kind;
  };
  assert.equal(tool("a", "A short note"), "tool");
  assert.equal(tool("a", "view released"), "error");
  history.splice(-2);
  assert.equal(tool("b", "permission denied"), "error");
  history.splice(-2);
  assert.equal(tool("b", "view released\n"), "text");
});

test("performance flags sustained changes but ignores a single noisy run", async () => {
  const { performanceChanges } = await import("../quality/measurements.mjs");
  const sample = (historyMs) => ({ historyMs, startupMs: 1200, switchMs: 80, returnMs: 90, workingSetMiB: 500, chatNodes: 410 });
  const base = [200, 200, 220].map(sample);
  const warnings = (times) =>
    performanceChanges(base, times.map(sample))
      .filter((m) => m.review)
      .map((m) => m.metric);
  assert.deepEqual(warnings([200, 205, 900]), []);
  assert.deepEqual(warnings([200, 300, 330]), ["historyMs"]);
  assert.throws(() => warnings([200, 200]), /Missing/);
});

test("a changed control produces a highlighted comparison while tiny color shifts do not", async () => {
  const { pixels } = await import("../quality/compare.mjs");
  const a = { width: 100, height: 100, data: Buffer.alloc(40000, 80) };
  const b = { ...a, data: Buffer.alloc(40000, 85) };
  assert.equal(pixels(a, b).changed, 0);
  b.data.fill(255, 0, 400);
  const { review, changed, diff } = pixels(a, b);
  assert.equal(changed, 100);
  assert.ok(review);
  assert.equal(diff.data.readUInt32BE(), 0xff2671ff);
  assert.throws(() => pixels(a, { ...b, height: 90 }), /dimensions/);
});

test("an unavailable build cannot be reported as a reproduced failure", () => {
  const result = spawnSync(process.execPath, ["tools/quality/prove.mjs", "thinking", "compact-live", "missing.AppImage", "another-missing.AppImage"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Inconclusive/);
});

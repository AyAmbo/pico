import assert from "node:assert/strict";
import { it } from "node:test";
import { configureMcp, parseStatus, failureGuard } from "../../resources/bridge/mcp.mjs";
it("disconnecting an MCP server hides only tools in its exact pi namespace", async () => {
  const control = {};
  const definitions = [
    { name: "mcp__sample__ping", namespace: { name: "mcp__sample" } },
    { name: "mcp__sample___underscore", namespace: { name: "mcp__sample" } },
    { name: "mcp__sample___ping", namespace: { name: "mcp__sample_" } },
    { name: "mcp__sample__dev__ping", namespace: { name: "mcp__sample__dev" } },
  ];
  const load = async () => ({
    loadMcpConfig() {},
    createMcpExtension: () => (api) => definitions.forEach((d) => api.registerTool(d)),
  });
  const [mcp] = await configureMcp([{ name: "mcp" }], load, "", { entries: [{ name: "sample" }], inactive: [] }, false, control);
  const hidden = [];
  mcp.factory({
    registerTool: (def) => {
      if (def.exposure === "hidden") hidden.push(def.name);
    },
  });
  control.hide("sample");
  assert.deepEqual(hidden, ["mcp__sample__ping", "mcp__sample___underscore"]);
  hidden.length = 0;
  control.hide("sample-");
  assert.deepEqual(hidden, ["mcp__sample___ping"]);
});
it("ignores private diagnostic text in pi's connection report", () => {
  assert.deepEqual(parseStatus("docs: failed (direct)\n    secret\nconfig error: private\nsecond: needs sign-in, run /mcp login second (hidden)"), {
    servers: [
      { name: "docs", state: "failed", count: 0, exposure: "direct" },
      { name: "second", state: "needs sign-in", count: 0, exposure: "hidden" },
    ],
    invalid: true,
  });
});
it("stops a repeated failed MCP turn, never successful or distinct calls", () => {
  const reset = failureGuard();
  const turn = (arg, isError = true, name = "mcp__sample__ping") =>
    reset({ message: { content: [{ type: "toolCall", id: "id", name, arguments: { arg } }] }, toolResults: [{ isError, toolCallId: "id", toolName: name }] });
  for (let i = 0; i < 4; i++) {
    assert.equal(turn("a", false), false);
    assert.equal(turn("a", true, "bash"), false);
  }
  assert.equal(turn("a"), false);
  assert.equal(turn("a"), false);
  assert.equal(turn("b"), false);
  assert.equal(turn("b"), false);
  assert.equal(turn("b"), true);
  reset();
  assert.equal(turn("b"), false);
});

for (const second of ["", "b"])
  it("compares failed " + (second ? "batches" : "calls") + " independent of JSON key order and completion order", () => {
    const guard = failureGuard();
    function batch(n, mixed = false, second = "b") {
      const args = n % 2 ? { a: { y: 2, x: 1 }, b: [1, 2] } : { b: [1, 2], a: { x: 1, y: 2 } };
      const content = [args, second].filter(Boolean).map((value, i) => ({ type: "toolCall", id: n + "-" + i, name: "mcp__s__ping", arguments: { value } }));
      const toolResults = content.map((c, i) => ({ toolCallId: c.id, toolName: c.name, isError: !mixed || i === 0 }));
      return guard({ message: { content }, toolResults: n % 2 ? toolResults.reverse() : toolResults });
    }
    assert.deepEqual(
      [0, 1, 2].map((n) => batch(n, false, second)),
      [false, false, true],
    );
    guard();
    assert.deepEqual([batch(0), batch(1), batch(2, true), batch(3), batch(4), batch(5, false, "c")], Array(6).fill(false));
    guard();
    assert.equal(batch(0), false);
    assert.equal(batch(1), false);
    assert.equal(guard({ toolResults: [{ isError: true, toolName: "mcp__s__ping" }] }), false);
    assert.equal(batch(2), false);
  });

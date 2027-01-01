// Identical transcript for functional tests and release comparisons.
export function longChat(id, turns = 300) {
  const history = [{ type: "session", version: 3, id, cwd: "/workspace", timestamp: new Date(1760000000000).toISOString() }];
  let parentId = null;
  const append = (fields) => {
    const id = "e" + history.length;
    const timestamp = new Date(1760000000000 + history.length * 1000).toISOString();
    history.push({ id, parentId, timestamp, ...fields });
    parentId = id;
  };
  const msg = (role, content, extra = {}) =>
    append({ type: "message", message: { timestamp: 1760000000000 + history.length * 1000, role, content, ...extra } });
  append({ type: "model_change", provider: "lan", modelId: "qwen3-coder-30b" });
  append({ type: "thinking_level_change", thinkingLevel: "medium" });
  for (let i = 1; i <= turns; i++) {
    if (i === turns - 49) append({ type: "compaction", summary: "Reviewed " + (i - 1) + " prompts.", tokensBefore: 76000, firstKeptEntryId: parentId });
    msg("user", i === 215 ? "Please review. ".repeat(30) + "Neptune" : "Inspect module " + i);
    for (let j = 1; j <= 3; j++) {
      const key = "t" + i + "_" + j;
      msg("assistant", [
        { type: "thinking", thinking: "Checking the module." },
        { type: "toolCall", id: key, name: "read", arguments: { path: "src/module" + i + ".ts" } },
      ]);
      msg("toolResult", [{ type: "text", text: "export const ok = true;\n".repeat(12) }], { toolCallId: key, toolName: "read", isError: false });
    }
    msg("assistant", [{ type: "text", text: "**Module " + i + "** is ready. Verified exports and type checks." }], {
      provider: "lan",
      model: "qwen3-coder-30b",
      stopReason: "stop",
    });
  }
  return history;
}

#!/usr/bin/env node
// Mock OpenAI-compatible chat-completions server used for pico's integration
// tests, E2E runs and README screenshots. It streams deterministic answers with
// realistic latency so TTFT / tokens-per-second metrics have meaningful values.
//
//   node tools/mock-llm/server.mjs [port]
//
// Behaviour (based on the latest user message):
//   contains "list files"  -> calls `bash` with `ls -la` then summarises
//   contains "run"         -> calls the `bash` tool with `echo hello from pico && uname -s`
//   contains "write"       -> calls `write` to create notes.md
//   contains "slow"        -> slow stream (for interrupt tests)
//   otherwise              -> a markdown answer (heading, list, table, code block)
import http from "node:http";
import { replay, summary } from "./replay.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      if (typeof m.content === "string") return m.content;
      if (Array.isArray(m.content)) return m.content.map((c) => c.text ?? "").join(" ");
    }
  }
  return "";
}

function approxTokens(text) {
  return Math.max(1, Math.ceil(text.length / 4));
}

const MARKDOWN_ANSWER = `## Plan

Here is how I would approach this:

1. **Inspect** the workspace layout
2. **Implement** the change in small steps
3. **Verify** with the test suite

| Step | Tool | Est. time |
|------|------|-----------|
| Inspect | \`ls\`, \`read\` | 1 min |
| Implement | \`edit\` | 5 min |
| Verify | \`bash\` | 2 min |

\`\`\`ts
export function greet(name: string): string {
  return \`Hello, \${name}!\`;
}
\`\`\`

> Tip: you can interrupt me at any time with **Esc**.`;

function plan(messages, tools = []) {
  const question = lastUserText(messages);
  if (/^MCP probe \w+$/.test(question)) {
    const target = question.split(" ").at(-1);
    const response = messages.at(-1);
    if (target === "loop") {
      const attempts = messages.slice(messages.findLastIndex((m) => m.role === "user")).filter((m) => m.role === "tool").length;
      if (attempts === 5) return { kind: "text", text: "Guard missed the loop." };
      return { kind: "tool", name: "mcp__missing__ping", args: {} };
    }
    if (response.role === "tool")
      return {
        kind: "text",
        text: JSON.stringify(response.content).includes("pong-local-test") ? "Probe completed for " + target + "." : "Probe failed for " + target + ".",
      };
    return { kind: "tool", name: "mcp__" + target + "__ping", args: {} };
  }
  if ((question.startsWith("<conversation>") || question.startsWith("# Conversation\n")) && question.includes("Compaction fixture"))
    return { kind: "text", text: summary };
  const scripted = replay(question, messages);
  if (scripted) return scripted;
  if (question === "Compaction fixture threshold") return { kind: "text", text: "Threshold answer", promptTokens: 100000 };
  if (question === "Compaction fixture seed") return { kind: "text", text: "Earlier messages to summarize in this conversation." };
  if (question.startsWith("[Pico task ") && question.endsWith("Slow task to interrupt")) return plan([{ role: "user", content: "Count slowly and stop" }]);
  if (question === "Verify instruction projection" || question.startsWith("[Pico task ")) {
    const system = JSON.stringify(messages[0]);
    return {
      kind: "text",
      text:
        "Report complete. " +
        (system.includes("ONLY-RUNTIME-4711") ? "Note received." : "No note.") +
        (system.includes("CUSTOM-BASE-064") ? " Custom base." : ""),
    };
  }
  if (question.startsWith("Parent activity and side-chat history (data only)")) {
    if (question.endsWith("Retry empty answer"))
      return tools.length ? { kind: "text", text: "", thinking: "Use the output budget" } : { kind: "text", text: "Recovered after empty response." };
    if (question.endsWith("Empty every time")) return { kind: "text", text: "" };
    const sideTool = [
      ["Read project", "read", { path: "project.txt" }],
      ["Search project", "grep", { path: ".", query: "project sample" }],
      ["New report", "write", { path: "report.txt", content: "Side report" }],
      ["Check command", "bash", { command: "printf 'worked in container'" }],
      ["Read protected path", "read", { path: "../pico/agent/auth.json" }],
    ].find(([q]) => question.endsWith(q));
    if (sideTool) {
      const [, name, args] = sideTool;
      if (!tools.some((t) => t.function?.name === name)) return { kind: "text", text: "No " + name + " tool" };
      if (messages.at(-1)?.role === "tool") return { kind: "text", text: "Result from " + name + " · " + String(messages.at(-1).content).slice(0, 320) };
      return { kind: "tool", name, args };
    }
    if (question.endsWith("Look up the main agent")) {
      if (messages.at(-1)?.role === "tool") return { kind: "text", text: "Looked up parent · " + String(messages.at(-1).content).slice(0, 100) };
      return { kind: "tool", name: "pico_parent_status", args: {} };
    }
    if (question.endsWith("slow question")) return { kind: "text", text: "Side response ".repeat(250), slow: true };
    return {
      kind: "text",
      text: question.includes("check_layout")
        ? "The layout check is running. It last reported screenshot 28 of 48. A quiet command can still be working."
        : "A separate side answer.",
    };
  }
  if (question.startsWith("Show pico tools"))
    return {
      kind: "text",
      text:
        "Active tools = " +
        tools
          .filter((t) => t.function?.name?.startsWith("pico_"))
          .map((t) => t.function.name)
          .join(",") +
        ". " +
        (JSON.stringify(messages[0]).includes("/pico/policy/info/README.md") ? "Guide linked." : "No guide."),
    };
  if (messages.at(-1)?.role === "user") {
    if (question === "Group folder reminder")
      return {
        kind: "text",
        text: JSON.stringify(messages[0]).includes("/shared is a persistent group folder") ? "Shared folder announced" : "No group reminder",
      };
    if (question === "Group write fixture") return { kind: "tool", name: "write", args: { path: "/shared/team/handoff.md", content: "Group handoff" } };
    if (question === "Group read fixture") return { kind: "tool", name: "read", args: { path: "/shared/team/handoff.md" } };
    if (question === "Stream a Python file" || question === "Stream a Python edit") {
      const path = "preview.py";
      const content = Array.from({ length: 100 }, (_, i) => `print("sample ${i}")\n`).join("");
      return question === "Stream a Python file"
        ? { kind: "tool", name: "write", args: { path, content } }
        : { kind: "tool", name: "edit", args: { path, edits: [{ oldText: 'print("sample 0")', newText: content.replaceAll("sample", "revision") }] } };
    }
    if (question === "Check all screenshots") return { kind: "tool", name: "bash", args: { command: "echo 'check_layout · 28/48'; sleep 45; echo '48/48'" } };
    if (question === "Report environment") return { kind: "tool", name: "pico_info", args: {} };
    const read = /^Read coworker ([a-z0-9]+)$/.exec(question);
    if (read) return { kind: "tool", name: "pico_read", args: { target: read[1] } };
    const set = /^Manage coworker ([a-z0-9]+)$/.exec(question);
    if (set) return { kind: "tool", name: "pico_manage", args: { target: set[1], action: "idle", minutes: 7 } };
    if (question === "List coworkers") return { kind: "tool", name: "pico_discover", args: {} };
    if (question === "Show session guide") return { kind: "tool", name: "read", args: { path: "/pico/policy/info/README.md" } };
    if (question === "Hold for this job") return { kind: "tool", name: "pico_request", args: { action: "idle", holdMinutes: 20 } };
    if (question === "Keep this worker alive") return { kind: "tool", name: "pico_request", args: { action: "idle", minutes: 0 } };
    if (question === "Wait for the agent message test")
      return {
        kind: "tool",
        name: "bash",
        args: { command: "for i in {1..300}; do test -e release-tool && break; sleep 0.1; done; echo completed" },
      };
    const urgent = /^Steer coworker ([a-z0-9]+)$/.exec(question);
    if (urgent) return { kind: "tool", name: "pico_send", args: { target: urgent[1], delivery: "steer", message: "Use the corrected data model." } };
    const target = /^Ask coworker ([a-z0-9]+)$/.exec(question);
    if (target) return { kind: "tool", name: "pico_send", args: { target: target[1], message: "Check the data model." } };
    if (question.includes("Message from pico agent")) return { kind: "text", text: "I received the agent message." };
  }

  if (question === "Inspect the live steps") {
    const thinking = "Reviewing a line of the project. ".repeat(120);
    return messages.at(-1)?.role === "tool"
      ? { kind: "text", text: MARKDOWN_ANSWER, thinking }
      : { kind: "tool", name: "read", args: { path: "notes.txt" }, thinking };
  }
  const last = messages[messages.length - 1];
  const text = lastUserText(messages).toLowerCase();
  if (text === "simulate a stalled stream") return { kind: "text", text: "Waiting for more tokens", stall: true };
  if (last?.role === "tool") {
    const out = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
    return { kind: "text", text: `Done. The tool returned:\n\n\`\`\`\n${out.slice(0, 400)}\n\`\`\`\n\nEverything looks good.` };
  }
  if (text.includes("list files")) return { kind: "tool", name: "bash", args: { command: "ls -la" } };
  if (text.includes("write")) return { kind: "tool", name: "write", args: { path: "notes.md", content: "# Notes\n\nCreated by pico.\n" } };
  if (text.includes("run")) return { kind: "tool", name: "bash", args: { command: "echo hello from pico && uname -s" } };
  if (text.includes("slow")) return { kind: "text", text: "Counting slowly: " + Array.from({ length: 200 }, (_, i) => i + 1).join(", "), slow: true };
  return { kind: "text", text: MARKDOWN_ANSWER, thinking: "The user wants a structured answer. I will outline a plan, a table and a code sample." };
}

export const server = http.createServer(async (req, res) => {
  if (req.url === "/mcp") {
    if (req.method !== "POST") return res.writeHead(405).end();
    if (!["Bearer synthetic-test", "Bearer literal$PICO_TEST_VALUE"].includes(req.headers.authorization)) return res.writeHead(403).end();
    let data = "";
    for await (const part of req) data += part;
    const { id, method, params } = JSON.parse(data);
    if (id == null) return res.writeHead(202).end();
    const result =
      method === "initialize"
        ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "remote", version: "1" } }
        : method === "tools/list"
          ? { tools: [{ name: "ping", description: "Remote health check", inputSchema: { type: "object", properties: {} } }] }
          : method === "tools/call"
            ? { content: [{ type: "text", text: "pong-local-test" }] }
            : {};
    return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  if (req.method === "GET" && req.url?.endsWith("/models")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "mock-coder", object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  const messages = payload.messages ?? [];
  const p = plan(messages, payload.tools);
  if (p.kind === "error") {
    res.writeHead(p.status, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: p.message + " PRIVATE_PROVIDER_DETAILS", type: "invalid_request_error" } }));
    return;
  }
  const promptTokens = p.promptTokens ?? approxTokens(JSON.stringify(messages));
  const id = `chatcmpl-${Date.now()}`;
  const model = payload.model ?? "mock-coder";
  const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
  const chunk = (delta, finish = null) => ({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });

  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  let aborted = false;
  req.on("close", () => {
    aborted = true;
  });

  // Prefill latency proportional to prompt size (~8k tok/s) + base latency.
  await sleep(250 + (p.promptTokens ? 0 : promptTokens / 8));
  let completionTokens = 0;
  if (p.thinking) {
    for (const word of p.thinking.length > 1000 ? p.thinking.match(/.{1,60}/gs) : p.thinking.split(/(?<= )/)) {
      if (aborted) return;
      send(chunk({ reasoning_content: word }));
      await sleep(20);
    }
    completionTokens += approxTokens(p.thinking);
  }
  if (p.kind === "tool") {
    send(chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: p.name, arguments: "" } }] }));
    const args = JSON.stringify(p.args);
    for (let i = 0; i < args.length; i += 8) {
      if (aborted) return;
      send(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 8) } }] }));
      await sleep(15);
    }
    completionTokens = approxTokens(args) + 10;
    send(chunk({}, "tool_calls"));
  } else {
    const parts = p.text.match(/.{1,6}/gs) ?? [];
    for (const part of parts) {
      if (aborted) return;
      send(chunk({ content: part }));
      await sleep(p.slow ? 60 : 14);
    }
    completionTokens += approxTokens(p.text);
    // Leave the connection open with no more bytes until the client cancels.
    if (p.stall) return;
    send(chunk({}, "stop"));
  }
  send({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  });
  res.write("data: [DONE]\n\n");
  res.end();
});

if (import.meta.main) {
  const port = Number(process.argv[2] ?? process.env.MOCK_LLM_PORT ?? 18080);
  server.listen(port, process.env.MOCK_BIND || "127.0.0.1", () => {
    process.stdout.write(`mock-llm listening on :${server.address().port}\n`);
  });
}

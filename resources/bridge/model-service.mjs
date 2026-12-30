// Separate, read-only Podman helper. stdin belongs to the desktop. Untrusted
// workers can only request inference through the socket in their own session.
import { createServer } from "node:net";
import { once } from "node:events";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const control = createInterface({ input: process.stdin });
const socket = "/channel/model.sock";
const send = (record) => process.stdout.write(JSON.stringify(record) + "\n");
const key = (m) => m.provider + "/" + m.id;
let runtime,
  catalog = [],
  primary;
const permitted = new Map();
const running = new Map();
const apiVersion = "pico-1";
const server = createServer((client) => {
  const abort = new AbortController();
  client.on("error", () => client.destroy());
  client.on("close", () => {
    abort.abort();
    running.delete(client);
  });
  client.setTimeout(30000, () => client.destroy());
  let size = 0;
  const buffers = [];
  client.on("data", (chunk) => {
    size += chunk.length;
    if (size > 96 * 1024 * 1024 || running.has(client)) {
      client.destroy();
      return;
    }
    buffers.push(chunk);
    if (!chunk.includes(10)) return;
    client.pause();
    client.setTimeout(0);
    void handle(client, Buffer.concat(buffers).toString(), abort).catch(() => {
      if (!client.destroyed) client.end('{"failure":"The model service could not complete this request."}\n');
    });
  });
});
server.maxConnections = 32;
function publicModel(m) {
  const { id, name, provider, reasoning, input, contextWindow, maxTokens, cost, thinkingLevelMap } = m;
  return { id, name, provider, reasoning, input, contextWindow, maxTokens, cost, thinkingLevelMap };
}
function select(command) {
  const previous = primary;
  const requested = command.current ?? previous;
  const match = catalog.find((m) => key(m) === requested);
  if (command.type === "select" && command.current && !match) {
    send({ id: command.id, error: "The model is not configured in this profile." });
    return;
  }
  primary = match ? key(match) : !requested && catalog[0] ? key(catalog[0]) : undefined;
  const access = command.access;
  permitted.clear();
  for (const m of catalog) {
    if (key(m) === primary || access?.mode === "all" || (access?.mode === "selected" && access.additional.includes(key(m)))) permitted.set(key(m), m);
  }
  for (const [client, job] of running)
    if (!permitted.has(job.key)) {
      job.abort.abort();
      client.destroy();
    }
  send({ id: command.id, primary, models: catalog.map(publicModel) });
}
async function handle(client, line, abort) {
  const body = JSON.parse(line);
  if (body.type === "models") {
    client.end(JSON.stringify({ version: apiVersion, primary, models: Array.from(permitted.values(), publicModel) }) + "\n");
    return;
  }
  const model = permitted.get(body.key);
  if (!model || body.type !== "stream" || !Array.isArray(body.messages)) {
    client.end('{"failure":"Model access denied. Check Permissions → Pi → Model access."}\n');
    return;
  }
  running.set(client, { abort, key: body.key });
  // Only the trusted SDK chooses the URL, headers, credentials and provider.
  // Never spread worker-supplied options, paths, environment or callbacks.
  const options = {
    signal: abort.signal,
    sessionId: createHash("sha256")
      .update(process.env.HOSTNAME + "/" + String(body.sessionId || "main"))
      .digest("hex"),
  };
  if (["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(body.reasoning)) options.reasoning = body.reasoning;
  if (Number.isSafeInteger(body.maxTokens) && body.maxTokens > 0) options.maxTokens = Math.min(body.maxTokens, model.maxTokens);
  if (Number.isFinite(body.temperature)) options.temperature = body.temperature;
  const stream = runtime.streamSimple(model, { messages: body.messages }, options);
  for await (const event of stream) {
    if (abort.signal.aborted) break;
    if (event.type === "error") {
      const status = event.error?.errorMessage?.match(/\b(401|403|404|408|429|5\d\d)\b/)?.[0];
      const msg = event.error?.errorMessage ?? "";
      const failure = /authentica|sign.?in|expired|invalid.*key|unauthorized|token.*refresh/i.test(msg)
        ? "Provider sign-in failed. Check Providers & models."
        : /context.*(length|exceed|limit|window)|too many tokens/i.test(msg)
          ? "Model context limit reached. Compact the session or choose a larger model."
          : "Model request failed" + (status ? " (HTTP " + status + ")" : "") + ". Check the provider and session network.";
      client.end(JSON.stringify({ failure }) + "\n");
      return;
    }
    if (!client.write(JSON.stringify(event) + "\n")) await once(client, "drain", { signal: abort.signal });
  }
  client.end();
}
async function boot(command) {
  const { ModelRuntime } = await import(pathToFileURL(join(process.argv[2], "dist/index.js")).href);
  mkdirSync("/tmp/agent", { recursive: true, mode: 0o700 });
  writeFileSync("/tmp/agent/models.json", command.config, { mode: 0o600 });
  const env = command.variables ?? {};
  for (const [name, value] of Object.entries(env)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !Object.hasOwn(process.env, name)) process.env[name] = value;
  runtime = await ModelRuntime.create({ modelsPath: "/tmp/agent/models.json", authPath: "/credentials/auth.json", allowModelNetwork: false });
  if (runtime.getError()) throw Error("Invalid model configuration");
  catalog = runtime.getAvailableSnapshot().filter((m) => m.id && m.provider && !m.provider.includes("/") && (!m.type || m.type === "chat"));
  rmSync(socket, { force: true });
  server.listen(socket);
  await once(server, "listening");
  chmodSync(socket, 0o666);
  select(command);
}
async function stop() {
  for (const { abort } of running.values()) abort.abort();
  server.close();
  await runtime?.dispose();
  process.exit(0);
}
process.on("SIGTERM", stop);
try {
  for await (const line of control) {
    const cmd = JSON.parse(line);
    if (!runtime) await boot(cmd);
    else if (cmd.type === "select") select(cmd);
  }
  await stop();
} catch {
  send({ error: "Unable to initialize the model service. Check Providers & models and the installed pi version." });
  process.exitCode = 1;
  await stop();
}

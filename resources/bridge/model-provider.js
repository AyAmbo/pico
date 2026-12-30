// This code runs with worker privileges. Approval lives in model-service.mjs.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createConnection } from "node:net";
import { createInterface } from "node:readline";
import { once } from "node:events";

async function* request(payload, signal) {
  const connection = createConnection({ path: "/pico/models/model.sock", signal });
  const lines = createInterface({ input: connection });
  try {
    await once(connection, "connect", { signal });
    connection.write(JSON.stringify(payload) + "\n");
    for await (const line of lines) yield JSON.parse(line);
  } finally {
    lines.close();
    connection.destroy();
  }
}
function streamSimple(model, context, options) {
  const out = createAssistantMessageEventStream();
  void (async () => {
    let failure = "Model service unavailable. Restart pi to reconnect.";
    try {
      const payload = {
        type: "stream",
        key: model.provider + "/" + model.id,
        messages: context.messages,
        sessionId: options.sessionId,
        reasoning: options.reasoning,
        maxTokens: options.maxTokens,
        temperature: options.temperature,
      };
      const override = await options.onPayload?.(payload, model);
      for await (const evt of request(override ?? payload, options.signal)) {
        if (evt.failure) {
          failure = evt.failure;
          break;
        }
        out.push(evt);
        if (evt.type === "done" || evt.type === "error") {
          out.end();
          return;
        }
      }
    } catch {
      /* Do not forward the service's internal connection details. */
    }
    const reason = options.signal?.aborted ? "aborted" : "error";
    out.push({
      type: "error",
      reason,
      error: {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: reason,
        errorMessage: failure,
      },
    });
    out.end();
  })();
  return out;
}
export async function registerModels(pi) {
  const names = [];
  for await (const info of request({ type: "models" }, AbortSignal.timeout(10000))) {
    const groups = new Map();
    for (const m of info.models) {
      if (!groups.has(m.provider)) groups.set(m.provider, []);
      const { provider, ...definition } = m;
      groups.get(provider).push({ ...definition, type: "chat" });
    }
    for (const [provider, models] of groups) {
      pi.registerProvider(provider, { baseUrl: "http://pico.invalid", apiKey: "session", api: "pico-session", models, streamSimple });
      names.push(provider);
    }
    return { names, primary: info.primary };
  }
  throw Error("No response from the model service.");
}
export default async function (pi) {
  let previous = [];
  const update = async () => {
    for (const id of previous) pi.unregisterProvider(id);
    const { names, primary } = await registerModels(pi);
    previous = names;
    return primary;
  };
  const primary = await update();
  pi.events.on("pico:models", ({ resolve, reject }) => void update().then(resolve, reject));
  if (primary) pi.events.on("pico:initial-model", (set) => set(primary));
}

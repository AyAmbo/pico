import { isDeepStrictEqual } from "node:util";
import conversations from "../fixtures/conversations.json" with { type: "json" };

export const summary = "Pico fixture summary";
const mismatch = { kind: "error", status: 400, message: "Replay received unexpected tool history" };

function matches(step, call) {
  if (!call?.id || call.function?.name !== step.name) return false;
  try {
    return isDeepStrictEqual(JSON.parse(call.function.arguments), step.args);
  } catch {
    return false;
  }
}

// Read progress from this request alone. Retries and concurrent sessions must
// never advance each other's scripts. Never store real prompts or tool output.
export function replay(question, messages) {
  if (!Object.hasOwn(conversations, question)) return undefined;
  const { beforeSummary, steps } = conversations[question];
  const start = messages.findLastIndex((m) => m.role === "user");
  if (beforeSummary && !JSON.stringify(messages.slice(0, start)).includes(summary)) return beforeSummary;
  let index = 0;
  const seen = new Set();
  let pending;
  for (const m of messages.slice(start + 1)) {
    const step = steps[index];
    if (step?.kind !== "tool") return mismatch;
    if (m.role === "assistant" && !pending && m.tool_calls?.length === 1) {
      const call = m.tool_calls[0];
      if (!matches(step, call) || seen.has(call.id)) return mismatch;
      seen.add(call.id);
      pending = call.id;
    } else if (m.role === "tool" && pending && m.tool_call_id === pending) {
      const text = Array.isArray(m.content) ? m.content.map((part) => part.text).join("\n") : m.content;
      if (typeof text !== "string" || text.trim() !== step.expectResult) return mismatch;
      index++;
      pending = undefined;
    } else return mismatch;
  }
  const step = steps[index];
  if (!step || pending) return mismatch;
  return step.repeat ? { ...step, thinking: step.thinking.repeat(step.repeat) } : step;
}

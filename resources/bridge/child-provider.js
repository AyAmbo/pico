// Loaded by pi-subagents for its own model runtime.
import { registerModels } from "./model-provider.js";
import { readFileSync } from "node:fs";
export default async function (pi) {
  await registerModels(pi);
  pi.on("before_agent_start", (event) => {
    const note = JSON.parse(readFileSync("/pico/policy/policy.json", "utf8")).pico;
    if (note?.shareInstructions && note.instructions) return { systemPrompt: event.systemPrompt + "\n\n" + note.instructions };
  });
}

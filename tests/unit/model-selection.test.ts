import { describe, expect, it } from "vitest";
import { branchSelection, nextSelection, profileModels } from "../../src/main/sessions/model-selection";
import { newSessionMeta } from "../../src/main/sessions/session-store";

const defaults = { defaultProvider: "custom", defaultModel: "deep", defaultThinkingLevel: "medium" };
const catalog = profileModels(
  [{ provider: "custom", id: "deep" }],
  {
    providers: {
      custom: {
        apiKey: "private",
        models: [
          { id: "deep", name: "Reasoning", reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "extra" }, headers: { example: "private" } },
          { id: "fast" },
          { id: "picture", type: "image" },
        ],
      },
    },
  },
  defaults,
);

describe("model selection before startup", () => {
  it("uses only chat model display fields, with the configured thinking levels", () => {
    expect(catalog.models.map((m) => m.id)).toEqual(["deep", "fast"]);
    expect(JSON.stringify(catalog.models)).not.toContain("private");
    const display = catalog.display();
    expect(display.model?.name).toBe("Reasoning");
    expect(display.thinkingLevel).toBe("medium");
    expect(display.availableThinkingLevels).toEqual(["off", "low", "medium", "high", "xhigh"]);
    const selected = nextSelection(catalog, undefined, { type: "cycle_thinking_level" });
    expect(selected.thinkingLevel).toBe("high");
    const plain = nextSelection(catalog, selected, { type: "cycle_model" });
    expect(catalog.display(plain).thinkingLevel).toBe("off");
    expect(nextSelection(catalog, plain, { type: "cycle_model" }).modelId).toBe("deep");
    expect(() => nextSelection(catalog, plain, { type: "set_thinking_level", level: "high" })).toThrow(/unavailable/);
    expect(() => nextSelection(catalog, undefined, { type: "set_model", provider: "custom", modelId: "absent" })).toThrow(/No matching model/);
  });
  it("selects just the restored branch and gives a pending change priority", () => {
    const meta = newSessionMeta("model", "container");
    const entries = [
      { type: "model_change", id: "a", parentId: null, timestamp: "", provider: "custom", modelId: "deep" },
      { type: "thinking_level_change", id: "b", parentId: "a", timestamp: "", thinkingLevel: "high" },
      { type: "model_change", id: "c", parentId: "a", timestamp: "", provider: "custom", modelId: "fast" },
    ];
    expect(branchSelection(entries, { ...meta, leafId: null })).toBeUndefined();
    expect(branchSelection(entries, { ...meta, leafId: "b" })).toEqual({ provider: "custom", modelId: "deep", thinkingLevel: "high" });
    expect(branchSelection(entries, meta)?.modelId).toBe("fast");
    const initialSelection = { provider: "custom", modelId: "deep", thinkingLevel: "low" };
    expect(branchSelection(entries, { ...meta, initialSelection })).toEqual(initialSelection);
  });
});

it("keeps thinking when reselecting a model", () => {
  const selection = { provider: "custom", modelId: "deep", thinkingLevel: "high" };
  expect(nextSelection(catalog, selection, { type: "set_model", provider: "custom", modelId: "deep" })).toEqual(selection);
});

import { activePath, buildIndex } from "@shared/chat-model";
import { fields, type ModelConfig } from "@shared/model-config";
import type { LiveState, PiModel, SessionEntry, SessionMeta } from "@shared/types";

export type ModelChange =
  { type: "set_model"; provider: string; modelId: string } | { type: "set_thinking_level"; level: string } | { type: "cycle_model" | "cycle_thinking_level" };

type Selection = NonNullable<SessionMeta["initialSelection"]>;
type Display = Pick<LiveState, "model" | "thinkingLevel" | "availableThinkingLevels">;
const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Only display fields may cross from models.json into a stopped session. */
export function profileModels(known: PiModel[], doc: ModelConfig, settings: Record<string, unknown>) {
  const choices = new Map<string, PiModel>();
  const maps = new Map<PiModel, Record<string, unknown>>();
  const key = (provider: string, id: string) => JSON.stringify([provider, id]);
  for (const m of known) choices.set(key(m.provider, m.id), { ...m, discovered: true });
  for (const [provider, config] of Object.entries(doc.providers)) {
    for (const entry of config.models ?? []) {
      if ((entry.type ?? "chat") !== "chat") continue;
      const model: PiModel = {
        provider,
        discovered: choices.get(key(provider, entry.id))?.discovered,
        id: entry.id,
        name: typeof entry.name === "string" ? entry.name : undefined,
        reasoning: entry.reasoning === true,
        contextWindow: typeof entry.contextWindow === "number" ? entry.contextWindow : undefined,
        maxTokens: typeof entry.maxTokens === "number" ? entry.maxTokens : undefined,
        input: Array.isArray(entry.input) ? entry.input.filter((v) => v === "text" || v === "image") : undefined,
      };
      choices.set(key(provider, entry.id), model);
      maps.set(model, fields(entry.thinkingLevelMap));
    }
  }
  const models = [...choices.values()];
  function display(preference?: Selection): Display {
    const provider = preference?.provider ?? settings.defaultProvider;
    const id = preference?.modelId ?? settings.defaultModel;
    const model = typeof provider === "string" && typeof id === "string" ? choices.get(key(provider, id)) : models[0];
    if (!model) return { model: undefined, thinkingLevel: undefined, availableThinkingLevels: [] };
    const overrides = fields(doc.providers[model.provider]?.modelOverrides);
    const map = maps.get(model) ?? fields(fields(overrides[model.id]).thinkingLevelMap);
    // pi's two extended levels need an explicit provider mapping.
    const availableThinkingLevels = !model.reasoning
      ? ["off"]
      : levels.filter((l) => map[l] !== null && (map[l] !== undefined || (l !== "xhigh" && l !== "max")));
    const requested = preference?.thinkingLevel ?? settings.defaultThinkingLevel;
    const thinkingLevel =
      typeof requested === "string" && availableThinkingLevels.includes(requested)
        ? requested
        : availableThinkingLevels.length === 1
          ? availableThinkingLevels[0]
          : undefined;
    return { model, thinkingLevel, availableThinkingLevels };
  }

  return { models, display };
}

/** A staged choice wins over the active branch until pi can apply it. */
export function branchSelection(entries: SessionEntry[], meta: SessionMeta): Selection | undefined {
  if (meta.initialSelection) return meta.initialSelection;
  let provider, modelId, thinkingLevel;
  // A transcript without forks is already in branch order. Side branches,
  // edited leaves and malformed parent links still use the full tree.
  const linear = meta.leafId === undefined && entries.every((e, i) => e.parentId === (entries[i - 1]?.id ?? null));
  for (const e of linear ? entries : activePath(buildIndex(entries), meta.leafId, entries)) {
    if (e.type === "model_change" && typeof e.provider === "string" && typeof e.modelId === "string") {
      provider = e.provider;
      modelId = e.modelId;
    } else if (e.message?.role === "assistant" && e.message.provider && e.message.model) {
      provider = e.message.provider;
      modelId = e.message.model;
    }
    if (e.type === "thinking_level_change" && typeof e.thinkingLevel === "string") thinkingLevel = e.thinkingLevel;
  }
  return provider && modelId ? { provider, modelId, thinkingLevel } : undefined;
}

export type ProfileModels = ReturnType<typeof profileModels>;

export function nextSelection(catalog: ProfileModels, previous: Selection | undefined, change: ModelChange): Selection {
  const { models } = catalog;
  const { model, availableThinkingLevels: allowed = [], thinkingLevel } = catalog.display(previous);
  if (change.type === "set_model" || change.type === "cycle_model") {
    const index = model ? models.indexOf(model) : -1;
    const next = change.type === "set_model" ? models.find((m) => m.id === change.modelId && m.provider === change.provider) : (models[index + 1] ?? models[0]);
    if (!next) throw Error("No matching model. Check Providers & models or start pi to refresh the list.");
    if (previous?.provider === next.provider && previous.modelId === next.id) return previous;
    return { provider: next.provider, modelId: next.id };
  }
  if (!model) throw Error("Select an available model first.");
  const level = change.type === "set_thinking_level" ? change.level : allowed[(allowed.indexOf(thinkingLevel ?? "") + 1) % allowed.length];
  if (!level || !allowed.includes(level)) throw Error("That thinking level is unavailable for this model.");
  return { provider: model.provider, modelId: model.id, thinkingLevel: level };
}

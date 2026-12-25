import type { IpcResult } from "@shared/ipc";
import {
  fields,
  isObject,
  sensitiveField,
  overrideKeys,
  stringValue,
  type Fields,
  type ModelConfig,
  type ModelEntry,
  type ModelKind,
  type ProviderConfig,
} from "@shared/model-config";

export type Inventory = IpcResult<"providers:inventory">;
export type Row = {
  key: string;
  id: string;
  type: ModelKind;
  index?: number;
  value: Fields;
  base: Fields;
  available: boolean;
};
export const modelTypes: Record<ModelKind, string> = { chat: "Chat", image: "Image generation", classifier: "Decision" };
export const apiNames: Record<string, string> = {
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "anthropic-messages": "Anthropic Messages",
  "google-generative-ai": "Google Generative AI",
  "google-vertex": "Google Vertex AI",
  "google-interactions": "Google Interactions",
  "openai-codex-responses": "OpenAI Codex Responses",
  "pi-messages": "Pi Messages",
  "azure-openai-responses": "Azure OpenAI Responses",
  "bedrock-converse-stream": "Amazon Bedrock",
  "mistral-conversations": "Mistral Conversations",
};

export function withField(data: Fields, k: string, v: unknown): Fields {
  const next = { ...data, [k]: v };
  if (v === undefined || v === "") delete next[k];
  return next;
}

export function replaceProvider(doc: ModelConfig, id: string, p: ProviderConfig | undefined): ModelConfig {
  const providers = { ...doc.providers, ...(p ? { [id]: p } : {}) };
  if (!p) delete providers[id];
  return { ...doc, providers };
}

export function uniqueId(base: string, ids: string[]) {
  let result = base;
  for (let n = 2; ids.includes(result); n++) result = base + "-" + n;
  return result;
}

export function modelRows(provider: string, p: ProviderConfig, inventory?: Inventory, saved?: ProviderConfig): Row[] {
  const rows: Row[] = [];
  const known = new Map<string, Fields>();
  const available = new Set<string>();
  for (const entry of inventory?.catalog ?? []) if (entry.provider === provider) known.set(entry.type + ":" + entry.id, { ...entry });
  for (const entry of inventory?.available ?? [])
    if (entry.provider === provider) {
      const key = "chat:" + entry.id;
      available.add(key);
      if (!known.has(key) && !saved?.models?.some((m) => m.id === entry.id && (!m.type || m.type === "chat"))) known.set(key, { ...entry });
    }
  for (const [index, m] of (p.models ?? []).entries()) {
    const type = m.type ?? "chat",
      key = type + ":" + m.id;
    rows.push({ id: m.id, key: "model-" + index, index, type, base: {}, value: m, available: available.has(key) });
    known.delete(key);
  }
  for (const type of Object.keys(overrideKeys) as ModelKind[]) {
    const overrides = fields(p[overrideKeys[type]]);
    for (const id of Object.keys(overrides)) if (!known.has(type + ":" + id)) known.set(type + ":" + id, {});
    for (const [key, base] of known) {
      if (!key.startsWith(type + ":")) continue;
      const id = key.slice(type.length + 1);
      rows.push({ id, key, type, base, value: fields(overrides[id]), available: available.has(key) });
    }
  }
  return rows;
}

export function changeRow(p: ProviderConfig, row: Row, value?: Fields): ProviderConfig {
  if (row.index !== undefined) {
    const models = [...(p.models ?? [])];
    if (value) models[row.index] = value as ModelEntry;
    else models.splice(row.index, 1);
    return { ...p, models };
  }
  const key = overrideKeys[row.type];
  const overrides = withField(fields(p[key]), row.id, value && Object.keys(value).length ? value : undefined);
  return withField(p, key, Object.keys(overrides).length ? overrides : undefined);
}

export const hasImage = (v: unknown) => Array.isArray(v) && v.includes("image");
export function copySettings(p: ProviderConfig, rows: Row[], source: Row, keys: string[]) {
  const values = { ...source.base, ...source.value };
  for (const row of rows) {
    let next = { ...row.value };
    for (const key of keys) {
      if (key === "cost") {
        const prices = { ...fields(source.base.cost), ...fields(source.value.cost) };
        if (Object.keys(prices).length)
          next.cost = { ...fields(next.cost), ...Object.fromEntries(["input", "output", "cacheRead", "cacheWrite"].map((k) => [k, prices[k] ?? 0])) };
      } else if (values[key] !== undefined) next = withField(next, key, values[key]);
    }
    p = changeRow(p, row, next);
  }
  return p;
}

export function matchesModel(row: Row, query: string) {
  return [row.id, row.value.name, row.base.name, row.value.baseUrl].some((s) => stringValue(s).toLowerCase().includes(query));
}

export function newModel(type: ModelKind, id: string): ModelEntry {
  if (type === "chat") return { id };
  return { type, id, api: type === "classifier" ? "typesafe-system-one" : "openrouter-images" };
}

export function catalogChoices(inv: Inventory | undefined) {
  const builtins = new Set(inv?.catalog.map((m) => m.provider));
  return (inv?.providers ?? []).filter((p) => builtins.has(p.id) || p.envVar || p.authKind === "oauth" || p.hasStoredKey || p.modelCount > 0);
}

export function endpointPort(url: unknown) {
  try {
    const u = new URL(stringValue(url));
    return u.port || (u.protocol === "https:" ? "443" : "80");
  } catch {
    return "";
  }
}

export type Change = { path: string; from: string; to: string };
export function differences(before: unknown, after: unknown, path = ""): Change[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (sensitiveField(path.split(" / ").at(-1) ?? "") && typeof (after ?? before) !== "boolean")
    return [{ path, from: before === undefined ? "None" : "Hidden", to: after === undefined ? "Removed" : "Updated" }];
  if ((isObject(before) || before === undefined) && (isObject(after) || after === undefined)) {
    const a = fields(before),
      b = fields(after);
    const children = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).flatMap((k) => differences(a[k], b[k], path ? path + " / " + k : k));
    if (children.length) return children;
  }
  if (path.endsWith(" / models") && (Array.isArray(before) || Array.isArray(after))) {
    const index = (items: unknown) => Object.fromEntries((Array.isArray(items) ? items : []).map((m) => [(m.type ?? "chat") + " · " + m.id, m]));
    const changes = differences(index(before), index(after), path + " by ID");
    if (changes.length) return changes;
  }
  const render = (v: unknown) => {
    if (v === undefined) return "—";
    if (typeof v === "number") return v.toLocaleString("en-US", { maximumFractionDigits: 12 });
    if (typeof v === "string") return v.replace(/\/\/[^/]*@/, "//••••@").split(/[?#]/)[0] ?? "";
    if (typeof v === "boolean") return v ? "On" : "Off";
    if (Array.isArray(v) && v.every((item) => typeof item === "string")) return v.join(", ");
    return v === null ? "Hidden level" : "Configured";
  };
  return [{ path, from: render(before), to: render(after) }];
}

export function configWarnings(doc: ModelConfig, inventory: Inventory | undefined) {
  const warnings: string[] = [];
  const builtins = new Set(inventory?.catalog.map((m) => m.provider));
  for (const [id, p] of Object.entries(doc.providers)) {
    const custom = !builtins.has(id);
    for (const m of p.models ?? []) {
      if (custom && ((!m.baseUrl && !p.baseUrl) || (!m.api && (!p.api || (m.type && m.type !== "chat")))))
        warnings.push(id + "/" + m.id + " needs an API format and endpoint unless supplied by an extension.");
      if (typeof m.maxTokens === "number" && typeof m.contextWindow === "number" && m.maxTokens > m.contextWindow)
        warnings.push(id + "/" + m.id + " has a maximum output larger than its context.");
    }
  }
  return warnings;
}

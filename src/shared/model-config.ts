import { visit } from "jsonc-parser";
import type { PiModel } from "./types";

// Keep the original objects as the editing model. Fields added by extensions or newer
// pi runtimes, including explicit nulls, must survive unrelated edits.
export type Fields = Record<string, unknown>;
export type ModelKind = "chat" | "image" | "classifier";
export const overrideKeys = { chat: "modelOverrides", image: "imageModelOverrides", classifier: "classifierModelOverrides" } as const;
export type ModelEntry = Fields & { id: string; type?: ModelKind };
export type ProviderConfig = Fields & { models?: ModelEntry[] };
export type ModelConfig = Fields & { providers: Record<string, ProviderConfig> };
export type ModelDefault = { provider: string; model: string } | null;
export interface ModelDraft {
  text: string;
  defaultModel: ModelDefault;
}
export interface ModelSnapshot extends ModelDraft {
  revision: string;
  schema: boolean;
  backup: boolean;
}
export interface CatalogModel extends PiModel {
  type: ModelKind;
  api?: string;
  available?: boolean;
  baseUrl?: string;
}
export interface ProbeRequest {
  profileId: string;
  sessionId: string;
  provider: string;
  connection: Fields;
  /** A stored key is only used for an explicitly confirmed request to the saved endpoint. */
  useStoredKey: boolean;
}
export interface ProbeResult {
  status: number;
  models: string[];
  listed: boolean;
}
export const isObject = (v: unknown): v is Fields => !!v && typeof v === "object" && !Array.isArray(v);
export const fields = (v: unknown): Fields => (isObject(v) ? v : {});
export const stringValue = (v: unknown) => (typeof v === "string" ? v : "");
export const formatted = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

export function parseObject(text: string): Fields {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    // JSON.parse can include part of an API key in the error message.
    const where = /(?:position \d+|line \d+ column \d+)/.exec(String(err));
    throw new Error("Invalid JSON" + (where ? " at " + where[0] : "") + ".");
  }
  if (!isObject(obj)) throw new Error("Expected a JSON object.");
  // JSON.parse silently accepts duplicate keys and discards all but the last one.
  const keys: Set<string>[] = [];
  let depth = 0;
  const enter = () => {
    if (++depth > 64) throw new Error("Too many nested objects or arrays.");
  };
  visit(text, {
    onObjectBegin() {
      keys.push(new Set());
      enter();
    },
    onObjectProperty(name, _offset, _length, line) {
      const current = keys.at(-1)!;
      if (current.has(name)) throw new Error("Duplicate JSON key on line " + (line + 1) + ".");
      current.add(name);
    },
    onArrayBegin: enter,
    onArrayEnd() {
      depth--;
    },
    onObjectEnd() {
      depth--;
      keys.pop();
    },
    onLiteralValue(value) {
      if (typeof value === "number" && !Number.isFinite(value)) throw new Error("Number is out of range.");
    },
  });
  return obj;
}

export function parseModels(text: string): ModelConfig {
  const doc = parseObject(text);
  if (!isObject(doc.providers)) throw new Error("models.json needs a providers object.");
  for (const [id, p] of Object.entries(doc.providers)) {
    if (!id.trim() || !isObject(p)) throw new Error("Each provider needs an ID and a settings object.");
    if (p.models !== undefined && !Array.isArray(p.models)) throw new Error(id + " · models must be an array.");
    const seen = new Set<string>();
    for (const m of p.models ?? []) {
      if (!isObject(m) || !stringValue(m.id).trim()) throw new Error(id + " · each model needs an ID.");
      const kind = m.type ?? "chat";
      if (typeof kind !== "string" || !Object.hasOwn(overrideKeys, kind)) throw new Error(id + " · unsupported model type. Open models.json to edit the file.");
      const key = JSON.stringify([kind, m.id]);
      if (seen.has(key)) throw new Error(id + " · duplicate " + String(kind) + " model ID “" + String(m.id) + "”.");
      seen.add(key);
    }
    for (const key of Object.values(overrideKeys)) {
      if (p[key] !== undefined && (!isObject(p[key]) || Object.values(p[key]).some((v) => !isObject(v))))
        throw new Error(id + " · " + key + " needs an object per model ID.");
    }
  }
  return doc as ModelConfig;
}

export function modelEndpoints(doc: unknown): string[] {
  return Object.values(fields(fields(doc).providers))
    .flatMap((p) => [stringValue(fields(p).baseUrl), ...(isObject(p) && Array.isArray(p.models) ? p.models.map((m) => stringValue(fields(m).baseUrl)) : [])])
    .filter(Boolean);
}

export function validateLimits(doc: ModelConfig): void {
  for (const [id, p] of Object.entries(doc.providers)) {
    const items: [string, Fields][] = (p.models ?? []).map((m) => [m.id, m]);
    for (const key of Object.values(overrideKeys)) for (const [mid, m] of Object.entries(fields(p[key]))) items.push([mid, fields(m)]);
    for (const [mid, m] of items) {
      const path = id + "/" + mid + " · ";
      for (const field of ["contextWindow", "maxTokens"]) {
        const n = m[field];
        if (n !== undefined && (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0)) throw new Error(path + field + " needs a positive whole number.");
      }
      const cost = fields(m.cost);
      const tiers = Array.isArray(cost.tiers) ? cost.tiers.map(fields) : [];
      for (const row of [cost, ...tiers])
        for (const k of ["input", "output", "cacheRead", "cacheWrite", "imageOutput"]) {
          const v = row[k];
          if (v !== undefined && (typeof v !== "number" || v < 0)) throw new Error(path + k + " price must be a non-negative number.");
        }
    }
  }
}

export const sensitiveField = (key: string) => /^(?:headers?|authorization|proxyAuthorization)$|api[_-]?key|token$|password|secret|credential/i.test(key);
// Never reuse masked strings as the source for an edit or a save.
export function redacted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redacted);
  if (!isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      sensitiveField(k) && typeof v !== "boolean"
        ? "••••••••"
        : k === "baseUrl" && typeof v === "string"
          ? v.replace(/\/\/[^/]*@/, "//••••@").split(/[?#]/)[0]
          : redacted(v),
    ]),
  );
}

export function withoutSecrets(value: Fields): Fields {
  return JSON.parse(
    JSON.stringify(value, (k, v) => {
      if (sensitiveField(k) && typeof v !== "boolean") return undefined;
      if (k === "baseUrl" && typeof v === "string" && /\/\/[^/]*@|[?#]/.test(v)) return undefined;
      return v;
    }),
  );
}

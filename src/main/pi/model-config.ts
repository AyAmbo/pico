import { createHash } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import { join } from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import {
  formatted,
  isObject,
  parseModels,
  parseObject,
  validateLimits,
  type Fields,
  type ModelDefault,
  type ModelDraft,
  type ModelSnapshot,
} from "@shared/model-config";
import { writeText } from "../core/json-store";
import { assertContainedDir, readNoFollow } from "../core/safe-fs";
import { profileModels } from "../sessions/model-selection";
import { modelsVersion } from "./credentials";
import type { PiModel } from "@shared/types";

const limit = 2_000_000;
const empty = formatted({ providers: {} });
function readFile(path: string, maxBytes = limit): string | null {
  if (!lstatSync(path, { throwIfNoEntry: false })) return null;
  const r = readNoFollow(path, { maxBytes });
  if (!r || r.size !== r.data.length) throw new Error("Cannot safely read the entire configuration file. Check its size and permissions.");
  return r.data.toString("utf8");
}

function defaultFrom(s: Fields): ModelDefault {
  return typeof s.defaultProvider === "string" && typeof s.defaultModel === "string" ? { provider: s.defaultProvider, model: s.defaultModel } : null;
}

function readCurrent(dir: string) {
  const agent = join(dir, "agent");
  assertContainedDir(agent, dir);
  const original = readFile(join(agent, "models.json"));
  const text = original ?? empty;
  const settings = parseObject(readFile(join(agent, "settings.json"), 8 * 1024 * 1024) ?? "{}");
  const defaultModel = defaultFrom(settings);
  const revision = createHash("sha256")
    .update(JSON.stringify([original, settings.defaultProvider, settings.defaultModel]))
    .digest("hex");
  return { text, settings, defaultModel, revision, original, agent };
}

const backupPath = (dir: string) => join(dir, "models.previous.json");
export class ModelFiles {
  private cached?: { path: string; validate: ValidateFunction };
  constructor(private readonly runtime: () => string | null) {}

  /** Opening a conversation must still work with malformed or missing provider settings. */
  offline(dir: string, discovered?: { version: string; models: PiModel[] }) {
    try {
      const { text, settings, agent } = readCurrent(dir);
      const known = discovered && discovered.version === modelsVersion(agent) ? discovered.models : [];
      return profileModels(known, parseModels(text), settings);
    } catch {
      return profileModels([], { providers: {} }, {});
    }
  }

  private schema() {
    const root = this.runtime();
    if (!root) return;
    const path = join(root, "schemas", "models.schema.json");
    if (path === this.cached?.path) return this.cached.validate;
    try {
      const text = readFile(path);
      if (!text) return;
      const validate = new Ajv2020({ strict: false, allErrors: true, ownProperties: true }).compile(JSON.parse(text));
      this.cached = { path, validate };
      return validate;
    } catch {
      return undefined;
    }
  }

  validate(text: string) {
    const doc = parseModels(text);
    validateLimits(doc);
    const schema = this.schema();
    const providers = doc.providers;
    if (schema && !schema(doc)) {
      // Report errors from the applicable model type, not every branch of pi's anyOf.
      const errors = schema.errors ?? [];
      const first =
        errors.find((e) => {
          const m = /\/models\/items\/anyOf\/(\d+)\//.exec(e.schemaPath);
          if (!m) return e.keyword !== "anyOf";
          const [, , pid, , index] = e.instancePath.split("/");
          const type = providers[pid ?? ""]?.models?.[Number(index)]?.type ?? "chat";
          return ["chat", "image", "classifier"][Number(m[1])] === type;
        }) ?? errors[0];
      throw new Error("Pi schema · " + (first?.instancePath || "models.json") + " " + (first?.message ?? "invalid settings"));
    }
    const normalized = formatted(doc);
    if (Buffer.byteLength(normalized) > limit) throw new Error("models.json exceeds 2 MB.");
    return normalized;
  }

  snapshot(dir: string): ModelSnapshot {
    const { text, defaultModel, revision } = readCurrent(dir);
    return { text, defaultModel, revision, schema: !!this.schema(), backup: !!lstatSync(backupPath(dir), { throwIfNoEntry: false })?.isFile() };
  }

  previous(dir: string): ModelDraft {
    const file = readFile(backupPath(dir), limit * 3);
    if (!file) throw new Error("No saved backup.");
    const data = parseObject(file);
    if (typeof data.text !== "string") throw new Error("Invalid backup.");
    return {
      text: data.text,
      defaultModel: isObject(data.defaultModel) ? defaultFrom({ defaultProvider: data.defaultModel.provider, defaultModel: data.defaultModel.model }) : null,
    };
  }

  save(dir: string, revision: string, draft: ModelDraft, reformat = false) {
    const next = this.validate(draft.text);
    const current = readCurrent(dir);
    if (current.revision !== revision) throw new Error("The model configuration changed outside this editor. Reload or compare before saving.");
    const defaultChanged = JSON.stringify(draft.defaultModel) !== JSON.stringify(current.defaultModel);
    let prior: string | undefined;
    try {
      prior = this.validate(current.text);
    } catch {
      // A damaged file can be repaired, but it is never the recovery point.
    }
    const modelsChanged = next !== prior || (reformat && next !== current.text);
    if (!modelsChanged && !defaultChanged) return false;
    // Keep recovery data outside the agent mount. Never replace a good backup with broken JSON.
    if (prior) writeText(backupPath(dir), JSON.stringify({ text: current.text, defaultModel: current.defaultModel }), 0o600);
    const file = join(current.agent, "models.json");
    if (modelsChanged) writeText(file, next, 0o600);
    if (defaultChanged) {
      const settings = current.settings;
      if (draft.defaultModel) {
        settings.defaultProvider = draft.defaultModel.provider;
        settings.defaultModel = draft.defaultModel.model;
      } else {
        delete settings.defaultProvider;
        delete settings.defaultModel;
      }
      try {
        writeText(join(current.agent, "settings.json"), formatted(settings), 0o600);
      } catch (err) {
        if (modelsChanged) {
          if (current.original === null) rmSync(file, { force: true });
          else writeText(file, current.original, 0o600);
        }
        throw err;
      }
    }
    return modelsChanged;
  }
}

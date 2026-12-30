import { join } from "node:path";
import type { ProviderInfo } from "@shared/ipc";
import type { PiModel } from "@shared/types";
import { readJsonRaw } from "../core/json-store";
import { modelsVersion, readCredentials, setConfiguredProvider, updateCredentials } from "./credentials";
import { ModelFiles } from "./model-config";
import { fields, isObject, type CatalogModel } from "@shared/model-config";
import type { Sandbox } from "./sandbox";

interface KnownProvider {
  id: string;
  name: string;
  envVar?: string;
  oauth?: boolean;
}

/** Provider shortcuts shown alongside the models discovered by pi. */
export const KNOWN_PROVIDERS: KnownProvider[] = [
  { id: "anthropic", name: "Anthropic", envVar: "ANTHROPIC_API_KEY", oauth: true },
  { id: "openai", name: "OpenAI", envVar: "OPENAI_API_KEY" },
  { id: "openai-codex", name: "ChatGPT (Codex subscription)", oauth: true },
  { id: "google", name: "Google Gemini", envVar: "GEMINI_API_KEY" },
  { id: "github-copilot", name: "GitHub Copilot", envVar: "COPILOT_GITHUB_TOKEN", oauth: true },
  { id: "openrouter", name: "OpenRouter", envVar: "OPENROUTER_API_KEY" },
  { id: "mistral", name: "Mistral", envVar: "MISTRAL_API_KEY" },
  { id: "groq", name: "Groq", envVar: "GROQ_API_KEY" },
  { id: "cerebras", name: "Cerebras", envVar: "CEREBRAS_API_KEY" },
  { id: "xai", name: "xAI", envVar: "XAI_API_KEY" },
  { id: "deepseek", name: "DeepSeek", envVar: "DEEPSEEK_API_KEY" },
  { id: "zai", name: "ZAI Coding Plan", envVar: "ZAI_API_KEY" },
  { id: "fireworks", name: "Fireworks", envVar: "FIREWORKS_API_KEY" },
  { id: "together", name: "Together AI", envVar: "TOGETHER_API_KEY" },
  { id: "huggingface", name: "Hugging Face", envVar: "HF_TOKEN" },
];

export class ProviderService {
  // Reuse discovery from setup or Settings. The stopped picker never launches a helper.
  private readonly discovered = new Map<string, { version: string; models: PiModel[] }>();
  readonly files: ModelFiles;
  constructor(
    private readonly sandbox: Sandbox,
    runtime: () => string | null = () => null,
  ) {
    this.files = new ModelFiles(runtime);
  }

  offline(profileDir: string) {
    return this.files.offline(profileDir, this.discovered.get(profileDir));
  }

  async inventory(profileDir: string) {
    const [available, catalog] = await Promise.all([
      this.models(profileDir).catch(() => null),
      this.sandbox.helper<{ providers: { id: string; name: string }[]; models: CatalogModel[] }>(profileDir, "catalog", () => ({})).catch(() => null),
    ]);
    const providers = await this.list(profileDir, available ?? []);
    const ids = new Set(providers.map((p) => p.id));
    for (const entry of catalog?.providers ?? [])
      if (!ids.has(entry.id)) {
        providers.push({ id: entry.id, name: entry.name || entry.id, hasStoredKey: false, authKind: "api_key", modelCount: 0 });
      }
    return { providers, available, catalog: catalog?.models ?? [] };
  }

  /** Models with usable credentials. Profile extensions must not run in the credential helper. */
  async models(profileDir: string): Promise<PiModel[]> {
    const version = modelsVersion(join(profileDir, "agent"));
    const r = await this.sandbox.pi(
      profileDir,
      ["--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-themes", "--list-models"],
      { timeoutMs: 60_000 },
    );
    if (r.code !== 0) throw new Error("pi could not list available models.");
    const { providers } = fields(readJsonRaw(join(profileDir, "agent", "models.json")));
    const lines = r.stdout.split("\n").filter((l) => l.trim());
    const out: PiModel[] = [];
    for (const line of lines.slice(1)) {
      const cols = line.trim().split(/\s{2,}/);
      if (cols.length < 2) continue;
      const p = fields(fields(providers)[cols[0]!]);
      const model = fields(Array.isArray(p.models) ? p.models.find((m) => isObject(m) && m.id === cols[1] && (m.type ?? "chat") === "chat") : null);
      const override = fields(fields(p.modelOverrides)[cols[1]!]);
      // The CLI rounds token counts. Never feed an abbreviated display value back into settings.
      const limit = (key: string, label?: string) => {
        const exact = model[key] ?? override[key];
        if (typeof exact === "number") return exact;
        return label && /^\d+$/.test(label) ? Number(label) : undefined;
      };
      out.push({
        provider: cols[0] as string,
        id: cols[1] as string,
        contextWindow: limit("contextWindow", cols[2]),
        maxTokens: limit("maxTokens", cols[3]),
        reasoning: cols[4] === "yes",
        input: cols[5] === "yes" ? ["text", "image"] : ["text"],
      });
    }
    this.discovered.set(profileDir, { version, models: out });
    return out;
  }

  async list(profileDir: string, knownModels?: PiModel[]): Promise<ProviderInfo[]> {
    const auth = readCredentials(profileDir) as Record<string, { type?: string }>;
    const modelsJson = readJsonRaw<{ providers?: Record<string, unknown> }>(join(profileDir, "agent", "models.json"));
    let models: PiModel[] = [];
    try {
      models = knownModels ?? (await this.models(profileDir));
    } catch {
      models = [];
    }
    const ids = new Set<string>([
      ...KNOWN_PROVIDERS.map((p) => p.id),
      ...Object.keys(auth),
      ...models.map((m) => m.provider),
      ...Object.keys(modelsJson?.providers ?? {}),
    ]);
    return [...ids]
      .map((id) => {
        const known = KNOWN_PROVIDERS.find((p) => p.id === id);
        const a = Object.hasOwn(auth, id) ? auth[id] : undefined;
        const custom = Object.hasOwn(modelsJson?.providers ?? {}, id);
        return {
          id,
          name: known?.name ?? id,
          hasStoredKey: !!a,
          authKind: a?.type === "oauth" ? "oauth" : a ? "api_key" : known?.oauth && !known.envVar ? "oauth" : custom ? "none" : "api_key",
          envVar: known?.envVar,
          modelCount: models.filter((m) => m.provider === id).length,
        } satisfies ProviderInfo;
      })
      .sort((a, b) => Number(b.modelCount > 0) - Number(a.modelCount > 0) || Number(b.hasStoredKey) - Number(a.hasStoredKey) || a.name.localeCompare(b.name));
  }

  async setApiKey(profileDir: string, provider: string, apiKey: string | null): Promise<void> {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(provider)) throw new Error("Invalid provider id");
    const key = apiKey?.trim() ?? "";
    if (key.startsWith("!")) throw new Error("Command-backed keys are not supported in pico (they would run on this computer).");
    await updateCredentials(profileDir, (auth) => {
      const next = { ...auth };
      if (key) next[provider] = { type: "api_key", key };
      else delete next[provider];
      return next;
    });
    setConfiguredProvider(profileDir, provider, !!key);
    this.discovered.delete(profileDir);
  }
}

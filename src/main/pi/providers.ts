import { join } from "node:path";
import type { ProviderInfo } from "@shared/ipc";
import type { PiModel } from "@shared/types";
import { readJsonRaw, readRegularText, writeJson, writeText } from "../core/json-store";
import { readCredentials, setConfiguredProvider, updateCredentials } from "./credentials";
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
  constructor(private readonly sandbox: Sandbox) {}

  /** Models with usable credentials. pi loads the profile's extensions for this, so it runs sandboxed. */
  async models(profileDir: string): Promise<PiModel[]> {
    const r = await this.sandbox.pi(profileDir, ["--list-models"], { timeoutMs: 60_000 });
    const lines = r.stdout.split("\n").filter((l) => l.trim());
    const out: PiModel[] = [];
    for (const line of lines.slice(1)) {
      const cols = line.trim().split(/\s{2,}/);
      if (cols.length < 2) continue;
      const parseK = (s?: string) => {
        if (!s) return undefined;
        const m = /^([\d.]+)([KM]?)$/.exec(s.trim());
        if (!m) return undefined;
        return Math.round(Number(m[1]) * (m[2] === "M" ? 1_000_000 : m[2] === "K" ? 1000 : 1));
      };
      out.push({
        provider: cols[0] as string,
        id: cols[1] as string,
        contextWindow: parseK(cols[2]),
        maxTokens: parseK(cols[3]),
        reasoning: cols[4] === "yes",
        input: cols[5] === "yes" ? ["text", "image"] : ["text"],
      });
    }
    return out;
  }

  async list(profileDir: string): Promise<ProviderInfo[]> {
    const auth = readCredentials(profileDir) as Record<string, { type?: string }>;
    const modelsJson = readJsonRaw<{ providers?: Record<string, unknown> }>(join(profileDir, "agent", "models.json"));
    let models: PiModel[] = [];
    try {
      models = await this.models(profileDir);
    } catch {
      models = [];
    }
    const ids = new Set<string>([...KNOWN_PROVIDERS.map((p) => p.id), ...Object.keys(auth), ...Object.keys(modelsJson?.providers ?? {})]);
    return [...ids]
      .map((id) => {
        const known = KNOWN_PROVIDERS.find((p) => p.id === id);
        const a = auth[id];
        const custom = !!modelsJson?.providers?.[id];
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
  }

  setDefaultModel(profileDir: string, provider: string, modelId: string, thinkingLevel?: string): void {
    const file = join(profileDir, "agent", "settings.json");
    const s = readJsonRaw<Record<string, unknown>>(file) ?? {};
    s.defaultProvider = provider;
    s.defaultModel = modelId;
    if (thinkingLevel) s.defaultThinkingLevel = thinkingLevel;
    writeJson(file, s);
  }

  defaultModel(profileDir: string): { provider?: string; model?: string; thinking?: string } {
    const s = readJsonRaw<{ defaultProvider?: string; defaultModel?: string; defaultThinkingLevel?: string }>(join(profileDir, "agent", "settings.json"));
    return { provider: s?.defaultProvider, model: s?.defaultModel, thinking: s?.defaultThinkingLevel };
  }

  modelsJson(profileDir: string): string {
    const f = join(profileDir, "agent", "models.json");
    return readRegularText(f) ?? '{\n  "providers": {}\n}\n';
  }

  setModelsJson(profileDir: string, text: string): void {
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("models.json must be a JSON object");
    writeText(join(profileDir, "agent", "models.json"), `${JSON.stringify(parsed, null, 2)}\n`);
  }
}

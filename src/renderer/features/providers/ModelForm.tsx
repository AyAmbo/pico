import { useState } from "react";
import { Copy, CopyPlus, RotateCcw, Trash2 } from "lucide-react";
import { fields, isObject, stringValue, type Fields, type ModelKind } from "@shared/model-config";
import { apiNames, hasImage, type Row, withField } from "./editor";
import { Compatibility, edit, Field, Flag, group, MapFields, Switch, type Editor } from "./Fields";

const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const rates = { input: "Input", output: "Output", cacheRead: "Cache read", cacheWrite: "Cache write" };
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

function Prices({ e, partial }: { e: Editor; partial: boolean }) {
  const cost = group(e, "cost");
  const prices = { ...cost, set: (next: Fields) => cost.set(partial ? next : { ...zero, ...next }) };
  const tiers = Array.isArray(cost.data.tiers) ? cost.data.tiers : [];
  function setTiers(rows: unknown[]) {
    prices.set(withField(cost.data, "tiers", rows.length ? rows : undefined));
  }
  return (
    <details>
      <summary>
        Pricing <small>USD per 1M tokens</small>
      </summary>
      <div className="model-grid">
        {Object.entries(rates).map(([k, title]) => (
          <Field key={k} e={prices} k={k} title={title} numeric hint="0" />
        ))}
        <Field e={prices} k="imageOutput" title="Image output" numeric hint="Output rate" />
        <button className="btn sm" onClick={() => edit(e, "cost", undefined)}>
          Reset pricing
        </button>
      </div>
      {tiers.map((t, i) => {
        const tier = { data: fields(t), set: (v: Fields) => setTiers(tiers.map((x, j) => (j === i ? v : x))) };
        return (
          <div key={i} className="model-grid tier">
            <Field e={tier} k="inputTokensAbove" title="Above input tokens" numeric />
            <button className="btn sm" onClick={() => setTiers(tiers.filter((_, j) => j !== i))}>
              Remove tier
            </button>
            {Object.entries(rates).map(([k, title]) => (
              <Field key={k} e={tier} k={k} title={title} numeric />
            ))}
          </div>
        );
      })}
      <button
        className="btn sm"
        onClick={() => setTiers([...tiers, { ...zero, inputTokensAbove: Number(fields(tiers.at(-1)).inputTokensAbove ?? 0) + 100000 }])}
      >
        Add pricing tier
      </button>
    </details>
  );
}

function Thinking({ e }: { e: Editor }) {
  return (
    <details>
      <summary>Thinking levels</summary>
      <p className="model-hint">Map a level to a value the server accepts, or hide it from the picker.</p>
      {levels.map((k) => {
        const v = e.data[k];
        return (
          <div key={k} className="model-grid">
            <label className="model-field">
              {k}
              <select
                className="select"
                value={v === null ? "hide" : typeof v === "string" ? "map" : "auto"}
                onChange={(ev) => edit(e, k, ev.target.value === "hide" ? null : ev.target.value === "map" ? k : undefined)}
              >
                <option value="auto">Inherit</option>
                <option value="map">Map to value</option>
                <option value="hide">Hide</option>
              </select>
            </label>
            {typeof v === "string" && (
              <label className="model-field">
                Server value
                <input className="input" value={v} onChange={(ev) => e.set({ ...e.data, [k]: ev.target.value })} />
              </label>
            )}
          </div>
        );
      })}
    </details>
  );
}

function Sampling({ e }: { e: Editor }) {
  const [level, setLevel] = useState("");
  const params = level ? group(group(e, "samplingParamsByThinkingLevel"), level) : group(e, "samplingParams");
  return (
    <details>
      <summary>Sampling by thinking level</summary>
      <label className="model-field">
        Edit sampling for
        <select className="select" value={level} onChange={(ev) => setLevel(ev.target.value)}>
          <option value="">All levels</option>
          {levels.map((l) => (
            <option key={l}>{l}</option>
          ))}
        </select>
      </label>
      <div className="model-grid" key={level}>
        <Field e={params} k="temperature" title="Temperature" numeric hint="Inherit" />
        <Field e={params} k="top_p" title="Top P" numeric hint="Inherit" />
        <Field e={params} k="top_k" title="Top K" numeric hint="Inherit" />
      </div>
      <MapFields e={params} exclude={["temperature", "top_p", "top_k"]} />
    </details>
  );
}

function InputLimits({ e }: { e: Editor }) {
  const images = group(e, "images"),
    resize = group(images, "resize");
  return (
    <details>
      <summary>Image resizing and request limits</summary>
      <div className="model-grid">
        <Field e={resize} k="maxWidth" title="Max width (px)" numeric hint="2000" />
        <Field e={resize} k="maxHeight" title="Max height (px)" numeric hint="2000" />
        <Field e={resize} k="maxBytes" title="Max encoded bytes" numeric hint="Inherit" />
        <Field e={resize} k="jpegQuality" title="JPEG quality" numeric hint="80" />
        <Field e={images} k="maxPerMessage" title="Images per message" numeric />
        <Field e={images} k="maxPerRequest" title="Images per request" numeric />
        <Field e={e} k="maxRequestBytes" title="Max request bytes" numeric />
      </div>
      <p className="model-hint">Resizing applies to new images. Pi may treat request limits as metadata only.</p>
    </details>
  );
}

const formats: Record<ModelKind, Record<string, string>> = {
  chat: apiNames,
  image: { "openrouter-images": "OpenRouter Images", "openrouter-chat-images": "OpenRouter Chat Images", "pi-image": "Pi Image" },
  classifier: {
    "typesafe-system-one": "TypeSafe System One",
    "cloudflare-workers-ai-system-one": "Cloudflare Workers AI",
    "openai-decisions": "OpenAI Decisions",
    "llama-cpp-classify": "llama.cpp",
    "pi-decision": "Pi Decision",
  },
};
export function ModelForm({
  row,
  provider,
  onChange,
  onDuplicate,
  onDelete,
  onBulk,
}: {
  row: Row;
  provider: Fields;
  onChange: (v: Fields) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onBulk?: () => void;
}) {
  const { value, base, type } = row;
  const custom = row.index !== undefined,
    chat = type === "chat";
  const api = stringValue(value.api ?? base.api ?? provider.api);
  const e = { data: value, base, set: onChange };
  const output = value.output ?? base.output;
  const vision = hasImage(value.input ?? base.input);
  const cache = group(e, "promptCache");
  const compat = group(e, "compat");
  const title = custom ? "Remove" : "Reset overrides";
  return (
    <div className="model-form">
      {!custom && <p className="model-hint">Catalog model · Empty fields inherit settings. Saving changes creates a per-model override.</p>}
      <div className="model-grid">
        {custom ? (
          <label className="model-field">
            Model ID
            <input className="input" spellCheck={false} value={row.id} onChange={(ev) => onChange({ ...value, id: ev.target.value })} />
          </label>
        ) : (
          <div className="model-field">
            Model ID<code>{row.id}</code>
          </div>
        )}
        <Field e={e} k="name" title="Display name" hint="Use model ID" />
        {type !== "image" && <Field e={e} k="contextWindow" title="Context window" numeric hint={chat ? "128000" : ""} />}
        {chat && <Field e={e} k="maxTokens" title="Max output" numeric hint="16384" />}
        <Switch
          label="Image input"
          on={vision}
          change={(on) => edit(e, "input", on ? ["text", "image"] : ["text"])}
          reset={value.input !== undefined ? () => edit(e, "input", undefined) : undefined}
        />
        {chat && (
          <Switch
            label="Reasoning"
            on={!!(value.reasoning ?? base.reasoning)}
            change={(on) => edit(e, "reasoning", on)}
            reset={value.reasoning !== undefined ? () => edit(e, "reasoning", undefined) : undefined}
          />
        )}
      </div>
      {type === "image" && (
        <Switch
          label="Return text alongside images"
          on={Array.isArray(output) && output.includes("text")}
          change={(on) => edit(e, "output", on ? ["image", "text"] : ["image"])}
          reset={value.output !== undefined ? () => edit(e, "output", undefined) : undefined}
        />
      )}
      <Prices e={e} partial={!custom} />
      <details>
        <summary>Advanced</summary>
        {custom && (
          <div className="model-grid">
            <Field e={e} k="api" title="API format" options={formats[type]} hint={chat ? "Use provider" : "Choose API"} />
            <Field e={e} k="baseUrl" title="Endpoint override" hint="Use provider" />
          </div>
        )}
        {chat && (
          <>
            <Thinking e={group(e, "thinkingLevelMap")} />
            {["openai-completions", "openai-responses", "azure-openai-responses"].includes(api) && <Sampling e={e} />}
            <details>
              <summary>Prompt cache lifetime</summary>
              <div className="model-grid">
                <Field e={cache} k="short" title="Short (seconds)" numeric />
                <Field e={cache} k="long" title="Long (seconds)" numeric />
              </div>
            </details>
          </>
        )}
        {type === "classifier" && (
          <div className="model-grid">
            <Field
              e={compat}
              k="imageInput"
              title="Classifier image format"
              options={{ assets: "Assets", images: "Images", "state-image-urls": "State image URLs" }}
            />
            <Flag e={compat} k="sendImageOptInHeader" title="Image opt-in header" />
          </div>
        )}
        <InputLimits e={group(e, "inputLimits")} />
        <details>
          <summary>Request headers</summary>
          <MapFields e={group(e, "headers")} secret />
        </details>
        {chat && (
          <details>
            <summary>Compatibility</summary>
            <Compatibility e={{ ...compat, base: { ...fields(provider.compat), ...compat.base } }} api={api} />
          </details>
        )}
      </details>
      <div className="model-actions">
        <button className="btn ghost sm" onClick={onDuplicate}>
          <CopyPlus size={14} />
          Duplicate
        </button>
        {onBulk && (
          <button className="btn ghost sm" onClick={onBulk}>
            <Copy size={14} />
            Copy settings
          </button>
        )}
        {(custom || Object.keys(value).length > 0) && (
          <button className="btn ghost sm danger" onClick={onDelete}>
            {custom ? <Trash2 size={14} /> : <RotateCcw size={14} />}
            {title}
          </button>
        )}
      </div>
    </div>
  );
}

import { useState } from "react";
import { Plus, RotateCcw, X } from "lucide-react";
import { fields, stringValue, type Fields } from "@shared/model-config";
import { Toggle } from "../../components/primitives";
import { withField } from "./editor";

export type Editor = { data: Fields; base?: Fields; set: (next: Fields) => void };
export function group({ data, base, set }: Editor, key: string): Editor {
  return { data: fields(data[key]), base: fields(base?.[key]), set: (next) => set(withField(data, key, Object.keys(next).length ? next : undefined)) };
}
export function edit(e: Editor, key: string, value: unknown) {
  e.set(withField(e.data, key, value));
}

function Numeric({ value, placeholder, change }: { value: unknown; placeholder: string; change: (v: unknown) => void }) {
  // A controlled number input otherwise rounds "0.00" to zero before the next keystroke.
  const [typing, setTyping] = useState<string>();
  const show = typing !== undefined && typing !== "" && Number(typing) === value ? typing : String(value ?? "");
  return (
    <input
      className="input"
      inputMode="decimal"
      value={show}
      placeholder={placeholder}
      onBlur={() => setTyping(undefined)}
      onChange={(event) => {
        const v = event.target.value;
        setTyping(v);
        change(!v ? undefined : Number.isFinite(Number(v)) && v.trim() ? Number(v) : v);
      }}
    />
  );
}

export function Field({
  e,
  k,
  title,
  hint = "",
  numeric,
  secret,
  options,
  own = false,
}: {
  e: Editor;
  k: string;
  title: string;
  hint?: string;
  numeric?: boolean;
  secret?: boolean;
  options?: Record<string, string>;
  own?: boolean;
}) {
  const v = e.data[k],
    change = (next: unknown) => edit(e, k, next);
  const placeholder = e.base?.[k] != null ? String(e.base[k]) + " (inherited)" : hint;
  return (
    <label className="model-field">
      <span>{title}</span>
      {options ? (
        <select className="select" value={String(v ?? "")} onChange={(ev) => change(ev.target.value)}>
          {!own && <option value="">{placeholder || "Inherit"}</option>}
          {typeof v === "string" && v && !Object.hasOwn(options, v) && <option value={v}>{v}</option>}
          {Object.entries(options).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      ) : numeric ? (
        <Numeric value={v} placeholder={placeholder} change={change} />
      ) : (
        <input
          className="input"
          autoComplete="off"
          type={secret ? "password" : "text"}
          spellCheck={false}
          value={stringValue(v)}
          placeholder={placeholder}
          onChange={(ev) => change(ev.target.value)}
        />
      )}
    </label>
  );
}

export function Flag({ e, k, title }: { e: Editor; k: string; title: string }) {
  const value = e.data[k],
    inherited = e.base?.[k];
  return (
    <label className="model-field">
      <span>{title}</span>
      <select
        className="select"
        value={typeof value === "boolean" ? String(value) : ""}
        onChange={(ev) => edit(e, k, ev.target.value ? ev.target.value === "true" : undefined)}
      >
        <option value="">{typeof inherited === "boolean" ? "Inherit · " + (inherited ? "On" : "Off") : "Inherit"}</option>
        <option value="true">On</option>
        <option value="false">Off</option>
      </select>
    </label>
  );
}

export function Switch({ label, on, change, reset }: { label: string; on: boolean; change: (v: boolean) => void; reset?: () => void }) {
  return (
    <div className="model-switch">
      <Toggle label={label} on={on} onChange={change} />
      <span>{label}</span>
      {reset && (
        <button className="icon-btn sm" onClick={reset} title={"Inherit " + label} aria-label={"Inherit " + label}>
          <RotateCcw size={12} />
        </button>
      )}
    </div>
  );
}

export function MapFields({ e, secret = false, exclude = [] }: { e: Editor; secret?: boolean; exclude?: string[] }) {
  const [key, setKey] = useState("");
  const name = key.trim();
  const valid = name && !Object.hasOwn(e.data, name) && !exclude.includes(name) && !["__proto__", "constructor", "prototype"].includes(name);
  return (
    <div className="model-map">
      {Object.entries(e.data)
        .filter(([k]) => !exclude.includes(k))
        .map(([k, v]) => (
          <div className="model-inline" key={k}>
            {typeof v === "boolean" ? (
              <Flag e={e} k={k} title={k} />
            ) : v !== null && typeof v === "object" ? (
              <span>{k} · Edit in JSON</span>
            ) : (
              <Field e={e} k={k} title={k} numeric={!secret && typeof v === "number"} secret={secret} />
            )}
            <button className="icon-btn sm" aria-label={"Remove " + k} onClick={() => edit(e, k, undefined)}>
              <X size={14} />
            </button>
          </div>
        ))}
      <div className="model-inline">
        <input
          className="input"
          autoComplete="off"
          placeholder={secret ? "Header name" : "Parameter name"}
          aria-label={secret ? "Header name" : "Parameter name"}
          value={key}
          onChange={(ev) => setKey(ev.target.value)}
        />
        <button
          className="btn sm"
          disabled={!valid}
          onClick={() => {
            e.set({ ...e.data, [name]: secret ? "" : 0 });
            setKey("");
          }}
        >
          <Plus size={14} />
          Add
        </button>
      </div>
    </div>
  );
}

export function Compatibility({ e, api }: { e: Editor; api: string }) {
  const chat = api === "openai-completions",
    responses = api.includes("responses"),
    anthropic = api === "anthropic-messages";
  return (
    <div className="model-grid">
      {(chat || responses || anthropic) && (
        <>
          <Flag e={e} k="sendSessionAffinityHeaders" title="Session affinity headers" />
          <Field
            e={e}
            k="sessionAffinityFormat"
            title="Affinity format"
            options={{ openai: "OpenAI", "openai-nosession": "OpenAI without session ID", openrouter: "OpenRouter" }}
          />
        </>
      )}
      {chat && (
        <>
          <Field e={e} k="maxTokensField" title="Output token field" options={{ max_tokens: "max_tokens", max_completion_tokens: "max_completion_tokens" }} />
          <Flag e={e} k="supportsReasoningEffort" title="Reasoning effort" />
          <Flag e={e} k="supportsUsageInStreaming" title="Stream usage" />
          <Field
            e={e}
            k="thinkingFormat"
            title="Thinking format"
            hint="Use pi default"
            options={Object.fromEntries(
              [
                "openai",
                "openrouter",
                "deepseek",
                "ant-ling",
                "together",
                "baseten",
                "zai",
                "qwen",
                "chat-template",
                "qwen-chat-template",
                "string-thinking",
              ].map((k) => [k, k]),
            )}
          />
        </>
      )}
      {(chat || responses) && (
        <>
          <Flag e={e} k="supportsDeveloperRole" title="Developer role" />
          <Field e={e} k="promptCacheKeyMode" title="Prompt cache key" options={{ auto: "Automatic", enabled: "Enabled", disabled: "Disabled" }} />
        </>
      )}
      {anthropic && (
        <>
          <Flag e={e} k="supportsLongCacheRetention" title="Long cache retention" />
          <Flag e={e} k="supportsTemperature" title="Temperature support" />
        </>
      )}
      {api.startsWith("google-") && <Field e={e} k="thinkingConfig" title="Thinking configuration" options={{ level: "Level", budget: "Budget" }} />}
      <p className="model-hint full">Inherit uses the provider or pi default. Other API-specific options stay in JSON.</p>
    </div>
  );
}

import { call } from "../../lib/api";
import { useState } from "react";
import { parse, type ParseError } from "jsonc-parser";
import { Check, Copy, Pencil } from "lucide-react";
import { appearance, builtins, fonts, normalizePair, type Mode, type ThemePair, type Appearance } from "@shared/appearance";
import { useApp } from "../../stores/app";
import { Modal, Toggle } from "../../components/primitives";
import { colors, palette } from "../../lib/theme";
import { toast } from "../../stores/ui";
import "./themes.css";

const modes: Mode[] = ["light", "dark"];
function Sample({ pair, mode }: { pair: ThemePair; mode: Mode }) {
  const shade = useApp((s) => s.state!.settings[mode === "dark" ? "darkShade" : "lightShade"]);
  const vars = pair === builtins[0] ? palette(mode, shade) : colors(mode, pair[mode]);
  return (
    <span aria-hidden="true" className="theme-sample" style={{ ...vars, background: vars["--bg"] }}>
      <i />
      <span>
        <b style={{ background: pair[mode].accent }} />
        <em />
        <em />
        <em />
      </span>
    </span>
  );
}

function importPair(raw: string, base: ThemePair) {
  const errors: ParseError[] = [];
  const x = parse(raw, errors, { allowTrailingComma: true });
  if (errors.length || !x || typeof x !== "object") throw Error("Check the theme JSON.");
  if (x.light && x.dark) return x;
  const mode = x.appearance ?? x.type;
  if (mode !== "light" && mode !== "dark") throw Error("Choose a Pico theme or a light or dark palette.");
  return {
    ...base,
    name: x.name ?? "Imported",
    [mode]: { canvas: x.canvas ?? x.colors?.["editor.background"], accent: x.accent ?? x.colors?.["focusBorder"] ?? x.colors?.["button.background"] },
  };
}
export function Gallery() {
  const settings = useApp((s) => s.state!.settings);
  const a = settings.appearance;
  const update = useApp((s) => s.updateSettings);
  const save = (patch: Partial<Appearance>) => void update({ appearance: appearance({ ...a, ...patch }) });
  const all = [...builtins, ...a.custom];
  const [draft, setDraft] = useState<ThemePair>();
  const [original, setOriginal] = useState<string>();
  const [error, setError] = useState("");
  const [raw, setRaw] = useState<string>();
  const selected = (mode: Mode) => {
    const pair = all.find((p) => p.name === a[mode])!;
    if (pair !== builtins[0]) return pair[mode];
    return { ...pair[mode], canvas: palette(mode, mode === "light" ? settings.lightShade : settings.darkShade)["--bg"]! };
  };
  const current = { light: selected("light"), dark: selected("dark"), name: "My theme" };
  function edit(pair: ThemePair, original?: string) {
    setError("");
    setOriginal(original);
    setDraft(pair);
    setRaw(undefined);
  }
  function commit() {
    const pair = normalizePair(draft);
    if (!pair) return setError("Enter a name and use a pale light canvas and a deep dark canvas for text contrast.");
    if (all.some((p) => p.name.toLowerCase() === pair.name.toLowerCase() && p.name !== original)) return setError("Choose a unique theme name.");
    if (!original && a.custom.length >= 40) return setError("Remove a custom theme first. Pico stores 40.");
    const custom = original ? a.custom.map((p) => (p.name === original ? pair : p)) : [...a.custom, pair];
    save({ custom, light: !original || a.light === original ? pair.name : a.light, dark: !original || a.dark === original ? pair.name : a.dark });
    setDraft(undefined);
  }
  function load(raw: string) {
    try {
      if (raw.length > 256000) throw Error("Choose a theme smaller than 256 KB.");
      const pair = normalizePair(importPair(raw, current));
      if (!pair) throw Error("Expected six-digit hex colors. Use a pale light canvas or a deep dark canvas.");
      edit({ ...pair, name: all.some((x) => x.name === pair.name) ? pair.name + " copy" : pair.name });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <div className="themes">
      <div className="theme-grid">
        {all.map((pair) => (
          <div key={pair.name} className="theme-card">
            <div className="row">
              {modes.map((mode) => (
                <button
                  key={mode}
                  aria-pressed={a[mode] === pair.name}
                  aria-label={pair.name + " " + mode}
                  title={"Use " + pair.name + " in " + mode + " mode"}
                  onClick={() => save({ [mode]: pair.name })}
                >
                  <Sample pair={pair} mode={mode} />
                  {a[mode] === pair.name && <Check size={16} />}
                </button>
              ))}
            </div>
            <div className="row">
              <strong className="grow ellipsis">{pair.name}</strong>
              {a.custom.includes(pair) && (
                <button className="icon-btn sm" title={"Edit " + pair.name} onClick={() => edit(pair, pair.name)}>
                  <Pencil size={14} />
                </button>
              )}
              <button className="icon-btn sm" title={"Duplicate " + pair.name} onClick={() => edit({ ...pair, name: pair.name + " copy" })}>
                <Copy size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="row wrap">
        <button className="btn sm" onClick={() => edit(current)}>
          Create theme
        </button>
        <label className="btn sm">
          Import JSON
          <input
            type="file"
            className="theme-upload"
            accept=".json,.jsonc"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              if (f.size > 256000) return setError("Choose a theme smaller than 256 KB.");
              try {
                load(await f.text());
              } catch {
                setError("Cannot read theme.");
              }
            }}
          />
        </label>
        <button className="btn sm" onClick={() => setRaw(JSON.stringify({ ...current, name: a.light === a.dark ? a.light : "My palette" }, null, 2))}>
          Export JSON
        </button>
        <button className="btn sm" onClick={() => save({ light: "Pico", dark: "Pico" })}>
          Use Pico
        </button>
      </div>
      {error && !draft && raw == null && <div role="alert">{error}</div>}
      {raw != null && (
        <Modal
          title="Share theme"
          onClose={() => {
            setRaw(undefined);
            setError("");
          }}
        >
          <p>Save this palette or paste another theme to preview it.</p>
          <textarea aria-label="Theme JSON" className="input mono" rows={12} style={{ width: "100%" }} value={raw} onChange={(e) => setRaw(e.target.value)} />
          <div className="row wrap">
            <button className="btn" onClick={() => void navigator.clipboard.writeText(raw).then(() => toast("success", "Copied theme"))}>
              Copy JSON
            </button>
            <button
              className="btn"
              onClick={async () => {
                try {
                  const pair = normalizePair(importPair(raw, current));
                  if (!pair) return setError("Check both palettes before saving.");
                  if (await call("theme:export", { pair }, "Could not export theme")) setRaw(undefined);
                } catch (e) {
                  setError((e as Error).message);
                }
              }}
            >
              Save JSON file
            </button>
            <button className="btn" onClick={() => load(raw)}>
              Preview import
            </button>
          </div>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
      {draft && (
        <Modal title={original ? "Edit theme" : "Create theme"} onClose={() => setDraft(undefined)}>
          <div className="col" style={{ gap: 14 }}>
            <input
              aria-label="Theme name"
              data-initial-focus
              className="input"
              maxLength={40}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
            {modes.map((mode) => (
              <div className="row wrap" key={mode}>
                <span className="theme-demo grow" style={{ ...colors(mode, draft[mode]), display: "block" }}>
                  <strong>{mode === "light" ? "Light" : "Dark"}</strong> · Message <b>Send</b>
                </span>
                {(["canvas", "accent"] as const).map((key) => (
                  <label key={key} className="row">
                    {key}
                    <input
                      aria-label={mode + " " + key}
                      type="color"
                      value={draft[mode][key]}
                      onChange={(e) => setDraft({ ...draft, [mode]: { ...draft[mode], [key]: e.target.value } })}
                    />
                  </label>
                ))}
              </div>
            ))}
            {error && <div role="alert">{error}</div>}
            <div className="row wrap">
              {original && (
                <button
                  className="btn"
                  onClick={() => {
                    save({ custom: a.custom.filter((x) => x.name !== original) });
                    setDraft(undefined);
                  }}
                >
                  Remove theme
                </button>
              )}
              <span className="grow" />
              <button className="btn primary" onClick={commit}>
                Save theme
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
export function Typography() {
  const a = useApp((s) => s.state!.settings.appearance);
  const save = (patch: Partial<Appearance>) => void useApp.getState().updateSettings({ appearance: { ...a, ...patch } });
  return (
    <details className="themes">
      <summary>Fonts, motion and math</summary>
      <div className="font-grid">
        {(["uiFont", "chatFont", "codeFont", "terminalFont"] as const).map((field, i) => (
          <label key={field}>
            {["Interface", "Chat", "Code", "Terminal"][i]} font
            <select className="input" value={a[field]} onChange={(e) => save({ [field]: e.target.value })}>
              {fonts
                .filter((f) => i < 2 || f === "Default" || f === "Fira Code" || f.toLowerCase().includes("mono"))
                .map((f) => (
                  <option key={f}>{f}</option>
                ))}
            </select>
          </label>
        ))}
        {(["codeSize", "terminalSize"] as const).map((field) => (
          <label key={field}>
            {field === "codeSize" ? "Code" : "Terminal"} · {a[field]} px
            <input type="range" min={10} max={26} step={0.5} value={a[field]} onChange={(e) => save({ [field]: Number(e.target.value) })} />
          </label>
        ))}
        <label>
          Motion
          <select className="input" value={a.motion} onChange={(e) => save({ motion: e.target.value as Appearance["motion"] })}>
            <option value="system">System</option>
            <option value="reduced">Reduced</option>
            <option value="full">Full</option>
          </select>
        </label>
        <div className="row">
          Render math <Toggle label="Render math" on={a.math} onChange={(math) => save({ math })} />
        </div>
      </div>
      <p className="muted">Uses installed fonts. Missing fonts use the system fallback.</p>
      <button className="btn sm" onClick={() => save({ ...appearance(), light: a.light, dark: a.dark, custom: a.custom })}>
        Reset fonts, motion and math
      </button>
    </details>
  );
}

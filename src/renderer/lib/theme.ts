import { appearance, builtins, type Swatch, type Mode } from "@shared/appearance";
import type { AppSettings } from "@shared/types";

export type ResolvedTheme = "light" | "dark";

export function resolveTheme(mode: AppSettings["theme"]): ResolvedTheme {
  if (mode === "system") return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  return mode;
}

const grey = (l: number) => {
  const v = Math.round(Math.max(0, Math.min(100, l)) * 2.55);
  const h = v.toString(16).padStart(2, "0");
  return `#${h}${h}${h}`;
};

/**
 * Derive the neutral palette from the base shade.
 * light: base white → light grey (100% → 84% lightness)
 * dark:  base black → dark grey  (0% → 18% lightness)
 */
export function palette(theme: ResolvedTheme, shade: number): Record<string, string> {
  const s = Math.max(0, Math.min(1, shade));
  if (theme === "dark") {
    const b = s * 18;
    return {
      "--bg": grey(b),
      "--bg-sidebar": grey(b + 3.5),
      "--bg-elev": grey(b + 6),
      "--bg-elev-2": grey(b + 9),
      "--bg-hover": grey(b + 11),
      "--bg-input": grey(b + 7),
      "--border": grey(b + 17),
      "--border-strong": grey(b + 27),
      "--text": "#f3f3f3",
      "--text-2": "#c9c9c9",
      "--muted": grey(Math.max(64, b + 59)),
      "--accent-text": mix("#ff8e42", "#ffffff", s * 0.46),
      "--code-bg": grey(b + 5),
      "--shadow": "0 8px 30px rgba(0,0,0,.55)",
    };
  }
  const b = 100 - s * 16;
  return {
    "--bg": grey(b),
    "--bg-sidebar": grey(b - 3.5),
    "--bg-elev": grey(Math.min(100, b + 2) - (s > 0 ? 0 : 2.5)),
    "--bg-elev-2": grey(b - 6),
    "--bg-hover": grey(b - 8),
    "--bg-input": grey(Math.min(100, b + 3)),
    "--border": grey(b - 13),
    "--border-strong": grey(b - 24),
    "--text": "#141414",
    "--text-2": "#2e2e2e",
    "--muted": grey(Math.min(40, b - 50)),
    "--code-bg": grey(b - 4),
    "--shadow": "0 8px 30px rgba(0,0,0,.14)",
  };
}

function mix(color: string, other: string, f: number) {
  const rgb = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  return (
    "#" +
    [1, 3, 5]
      .map((i) =>
        Math.round(rgb(color, i) * (1 - f) + rgb(other, i) * f)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
function luminance(hex: string) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => ((parseInt(hex.slice(i, i + 2), 16) / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function colors(theme: Mode, { canvas, accent }: Swatch): Record<string, string> {
  const p = palette(theme, 0),
    fg = theme === "dark" ? "#ffffff" : "#000000";
  for (const [key, hex] of Object.entries(p)) {
    if (!hex.startsWith("#")) continue;
    const tone = parseInt(hex.slice(1, 3), 16) / 255;
    p[key] = mix(canvas, fg, theme === "dark" ? tone : 1 - tone);
  }
  const on = luminance(accent) > 0.179 ? "#000000" : "#ffffff";
  const readable = (color: string) => {
    const bases = [p["--bg-hover"]!, mix(p["--bg-sidebar"]!, accent, 0.22), mix(p["--bg-elev"]!, accent, 0.14)].map((bg) => luminance(bg) + 0.05);
    for (let i = 0; i < 10; i++) {
      const adjusted = mix(color, fg, i / 10),
        l = luminance(adjusted) + 0.05;
      if (bases.every((bg) => Math.max(l / bg, bg / l) >= 4.5)) return adjusted;
    }
    return fg;
  };
  const status =
    theme === "dark"
      ? { "--ok": "#22b55e", "--warn": "#f5a524", "--danger": "#ef4444", "--info": "#3b9eff", "--paused": "#8b9cb5" }
      : { "--ok": "#024825", "--warn": "#5f3200", "--danger": "#7e1020", "--info": "#123c78", "--paused": "#303d51" };
  for (const [key, value] of Object.entries(status)) p[key] = readable(value);
  return {
    ...p,
    "--accent": accent,
    "--on-accent": on,
    "--accent-hover": mix(accent, on === "#ffffff" ? "#000000" : "#ffffff", 0.12),
    "--accent-press": mix(accent, on, 0.08),
    "--accent-text": readable(accent),
    "--focus-color": mix(accent, fg, 0.3),
    "--accent-soft": accent + "21",
    "--accent-soft-2": accent + "38",
    "--muted": readable(mix(canvas, fg, 0.64)),
  };
}
export const family = (font: string, base: string) =>
  font === "Default" ? base : font === "System" ? "system-ui" : font === "Monospace" ? "monospace" : '"' + font + '", ' + base;
export function applyTheme(
  settings: Pick<AppSettings, "theme" | "lightShade" | "darkShade" | "chatFontSize"> & Partial<Pick<AppSettings, "appearance">>,
): ResolvedTheme {
  const theme = resolveTheme(settings.theme);
  const root = document.documentElement;
  root.dataset.theme = theme;
  const a = settings.appearance ?? appearance();
  const pair = [...builtins, ...a.custom].find((x) => x.name === a[theme]) ?? builtins[0]!;
  const p = pair === builtins[0] ? palette(theme, theme === "dark" ? settings.darkShade : settings.lightShade) : colors(theme, pair[theme]);
  for (const key of [
    "accent",
    "on-accent",
    "accent-hover",
    "accent-press",
    "accent-text",
    "accent-soft",
    "accent-soft-2",
    "focus-color",
    "font",
    "mono",
    "ok",
    "warn",
    "danger",
    "info",
    "paused",
  ])
    root.style.removeProperty("--" + key);
  if (a.uiFont !== "Default") root.style.setProperty("--font", family(a.uiFont, "system-ui"));
  if (a.codeFont !== "Default") root.style.setProperty("--mono", family(a.codeFont, "monospace"));
  root.style.setProperty("--chat-family", family(a.chatFont, "var(--font)"));
  root.style.setProperty("--code-size", a.codeSize + "px");
  root.dataset.motion = a.motion;
  for (const [k, v] of Object.entries(p)) root.style.setProperty(k, v);
  root.style.setProperty("--chat-font", `${settings.chatFontSize}px`);
  window.dispatchEvent(new CustomEvent("pico-theme", { detail: a }));
  return theme;
}

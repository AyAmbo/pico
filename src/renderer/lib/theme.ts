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
      "--muted": grey(Math.max(58, b + 44)),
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

export function applyTheme(settings: Pick<AppSettings, "theme" | "lightShade" | "darkShade" | "chatFontSize">): ResolvedTheme {
  const theme = resolveTheme(settings.theme);
  const root = document.documentElement;
  root.dataset.theme = theme;
  const p = palette(theme, theme === "dark" ? settings.darkShade : settings.lightShade);
  for (const [k, v] of Object.entries(p)) root.style.setProperty(k, v);
  root.style.setProperty("--chat-font", `${settings.chatFontSize}px`);
  return theme;
}

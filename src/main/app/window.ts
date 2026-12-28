import { BrowserWindow, nativeTheme, screen, shell } from "electron";
import type { AppSettings, WindowState } from "@shared/types";
import { windowBounds } from "./window-bounds";

function placement(ws: WindowState) {
  return windowBounds(
    ws,
    screen.getPrimaryDisplay().workArea,
    screen.getAllDisplays().map((d) => d.workArea),
  );
}

export function revealWindow(win: BrowserWindow): void {
  if (win.isMinimized()) win.restore();
  if (!win.isMaximized() && !win.isFullScreen()) {
    const bounds = win.getBounds();
    const next = placement(bounds);
    if (bounds.x !== next.x || bounds.y !== next.y) win.setBounds(next);
  }
  win.show();
  win.focus();
}

export function createMainWindow(settings: AppSettings, preloadPath: string, iconPath: string, onState: (s: WindowState) => void): BrowserWindow {
  const ws = settings.window;
  const win = new BrowserWindow({
    ...placement(ws),
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: "pico",
    icon: iconPath,
    backgroundColor: settings.theme === "light" || (settings.theme === "system" && !nativeTheme.shouldUseDarkColors) ? "#ffffff" : "#000000",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
    },
  });
  // Some compositors never present the first frame of a hidden window.
  // Show it on load as well, without stealing focus if already shown or minimized.
  const show = () => {
    win.removeListener("ready-to-show", show);
    win.webContents.removeListener("did-finish-load", show);
    if (win.isVisible() || win.isMinimized()) return;
    if (ws.maximized) win.maximize();
    if (!win.isVisible() && !win.isMinimized()) win.show();
  };
  win.once("ready-to-show", show);
  win.webContents.once("did-finish-load", show);

  // All navigation stays inside the app; links open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (url !== win.webContents.getURL()) {
      e.preventDefault();
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    }
  });

  let saveTimer: NodeJS.Timeout | null = null;
  const save = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      const b = win.getNormalBounds();
      onState({ width: b.width, height: b.height, x: b.x, y: b.y, maximized: win.isMaximized() });
    }, 400);
  };
  win.on("resize", save);
  win.on("move", save);
  win.on("maximize", save);
  win.on("unmaximize", save);

  return win;
}

/** The smallest layout pico is designed for, in CSS pixels. */
const MIN_LAYOUT = { width: 640, height: 440 };

/**
 * The zoom factor actually applied: the user's interface size, reduced when the window is too
 * small to give the layout its minimum room (e.g. 200 % in a 720×480 window).
 */
export function effectiveZoom(win: BrowserWindow, uiScale: number): number {
  const { width, height } = win.getContentBounds();
  const fit = Math.min(width / MIN_LAYOUT.width, height / MIN_LAYOUT.height);
  // Only enlargement is limited: the chosen size is never reduced below 100 % (or below itself).
  return Math.min(uiScale, Math.max(fit, Math.min(1, uiScale)));
}

/** Apply the interface size now and whenever the window is resized. */
export function bindZoom(win: BrowserWindow, uiScale: () => number): () => void {
  const apply = () => {
    if (!win.isDestroyed()) win.webContents.setZoomFactor(effectiveZoom(win, uiScale()));
  };
  win.on("resize", apply);
  win.webContents.on("did-finish-load", apply);
  return apply;
}

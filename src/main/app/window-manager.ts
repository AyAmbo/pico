import { app, dialog, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { IpcResult } from "@shared/ipc";
import { logger } from "../core/log";
import type { Services } from "../services";
import { bindZoom, createMainWindow, revealWindow } from "./window";

const log = logger("window");

/** The window is a replaceable client of the running session service. Never
 * relaunch the app during recovery: normal startup stops leftover containers. */
export class WindowManager {
  private stopping = false;
  private resume: IpcResult<"app:uiReady"> = null;
  private failures: number[] = [];
  private loading: NodeJS.Timeout | undefined;
  private stalled: NodeJS.Timeout | undefined;
  private heartbeat: NodeJS.Timeout | undefined;
  private scheduled: NodeJS.Timeout | undefined;
  private dialogAbort?: AbortController;

  constructor(
    private readonly services: Services,
    private readonly resources: string,
    private readonly initialized: Promise<void>,
  ) {}

  start(): void {
    log.info("Display setup", {
      version: app.getVersion(),
      electron: process.versions.electron,
      desktop: process.env.XDG_SESSION_TYPE,
      accelerated: app.isHardwareAccelerationEnabled(),
    });
    app.on("child-process-gone", (_event, details) => {
      if (this.stopping || details.type !== "GPU" || details.reason === "clean-exit") return;
      log.warn("GPU process exited", { reason: details.reason, exitCode: details.exitCode });
      // Chromium restarts its GPU process. Request a fresh frame without
      // interrupting the user's input or changing the running sessions.
      const win = this.services.window;
      if (win && !win.isDestroyed() && !win.webContents.isCrashed()) win.webContents.invalidate();
    });
    this.open();
  }

  activate(recover: boolean): void {
    const win = this.services.window;
    if (this.stopping || !win || win.isDestroyed()) return;
    if (recover || win.webContents.isCrashed()) this.recover(false, recover);
    else revealWindow(win);
  }

  private open(keepMinimized = false, center = false): void {
    const s = this.services;
    const previous = s.window;
    const settings = s.settings.get();
    // An explicit rescue must also work if the compositor reported stale coordinates.
    const options = center ? { ...settings, window: { ...settings.window, x: undefined, y: undefined } } : settings;
    const win = createMainWindow(options, join(import.meta.dirname, "../preload/index.cjs"), join(this.resources, "icons", "icon.png"), (ws) =>
      s.settings.update({ window: ws }),
    );
    s.window = win;
    win.on("focus", () => s.refreshWindow());
    win.once("show", () => log.info("Window shown", { elapsedMs: Math.round(process.uptime() * 1000) }));
    s.applyZoom = bindZoom(win, () => s.settings.get().uiScale);
    // Construct the replacement before destroying a broken surface, otherwise
    // window-all-closed would quit pico and take the sessions with it.
    if (previous && !previous.isDestroyed()) {
      if (keepMinimized && previous.isMinimized()) win.once("show", () => win.minimize());
      previous.destroy();
    }
    const current = () => !this.stopping && s.window === win && !win.isDestroyed();
    win.once("closed", () => {
      if (s.window !== win) return;
      this.stop();
      s.window = null;
      s.applyZoom = null;
    });
    const wc = win.webContents;
    // A single failure can reject loadFile and emit did-fail-load as well.
    let failed = false;
    const fail = () => {
      if (!current() || failed) return;
      failed = true;
      this.failed(win);
    };
    wc.on("render-process-gone", (_event, details) => {
      if (!current()) return;
      log.error("Renderer exited", { reason: details.reason, exitCode: details.exitCode });
      fail();
    });
    wc.on("preload-error", (_event, _path, error) => {
      if (!current()) return;
      log.error("Window preload failed", error.name);
      fail();
    });
    wc.on("did-fail-load", (_event, code, _description, _url, mainFrame) => {
      if (!current() || !mainFrame || code === -3) return;
      log.error("Window load failed", { code });
      fail();
    });
    let missed = 0;
    const unresponsive = () => {
      if (!current() || failed || this.stalled) return;
      log.warn("Window stopped responding");
      this.stalled = setTimeout(() => {
        if (current()) void this.offerRecovery(win, "The pico window is not responding.");
      }, 5000);
    };
    const responsive = () => {
      missed = 0;
      if (!current() || failed || !this.stalled) return;
      clearTimeout(this.stalled);
      this.stalled = undefined;
      this.dialogAbort?.abort();
    };
    wc.on("unresponsive", unresponsive);
    wc.on("responsive", responsive);
    // A renderer stuck in JavaScript can miss input without Chromium reporting
    // a hang. Check the visible window's event loop without executing page code.
    // Count unanswered checks so a single long system sleep cannot trigger it.
    wc.ipc.on("pico:window-pong", responsive);
    this.heartbeat = setInterval(() => {
      if (!current() || failed || this.loading) return;
      if (!win.isVisible() || win.isMinimized()) {
        missed = 0;
        return;
      }
      if (missed >= 2) return unresponsive();
      missed++;
      try {
        wc.send("pico:window-ping");
      } catch {
        // The frame may already be gone. The exit handler handles crashes.
      }
    }, 4000);
    wc.on("before-input-event", (event, key) => {
      if (
        !current() ||
        key.type !== "keyDown" ||
        key.isAutoRepeat ||
        !key.control ||
        !key.shift ||
        key.alt ||
        (key.code !== "KeyR" && key.key.toLowerCase() !== "r")
      )
        return;
      event.preventDefault();
      this.recover();
    });
    // The renderer waits for startup IPC. Slow first-time setup on a portable
    // drive is not a stalled window. Watch for UI readiness once IPC can respond.
    void this.initialized.then(
      () => {
        if (!current() || failed) return;
        this.loading = setTimeout(() => {
          if (current()) void this.offerRecovery(win, "The pico window did not finish loading.");
        }, 30_000);
      },
      () => {
        /* The main process reports startup failures. */
      },
    );
    const load = process.env.ELECTRON_RENDERER_URL
      ? win.loadURL(process.env.ELECTRON_RENDERER_URL)
      : win.loadFile(join(import.meta.dirname, "../renderer/index.html"));
    void load.catch((err) => {
      if (err?.code !== "ERR_ABORTED" && err?.errno !== -3) fail();
    });
  }

  ready(): IpcResult<"app:uiReady"> {
    clearTimeout(this.loading);
    this.loading = undefined;
    if (!this.stalled) this.dialogAbort?.abort();
    const view = this.resume;
    this.resume = null;
    if (view) log.info("Window restored");
    else log.info("Interface ready", { elapsedMs: Math.round(process.uptime() * 1000) });
    return view;
  }

  private failed(win: BrowserWindow): void {
    this.clearTimers();
    const now = Date.now();
    this.failures = this.failures.filter((at) => now - at < 60_000);
    this.failures.push(now);
    // Never loop on a malformed transcript, a broken installation or memory pressure.
    if (this.failures.length > 2) {
      void this.offerRecovery(win, "The pico window failed repeatedly.");
      return;
    }
    this.scheduled = setTimeout(() => this.recover(true), 350);
  }

  private async offerRecovery(win: BrowserWindow, message: string): Promise<void> {
    if (this.dialogAbort || this.stopping || win !== this.services.window) return;
    const abort = new AbortController();
    this.dialogAbort = abort;
    try {
      const options: Electron.MessageBoxOptions = {
        type: "warning",
        title: "pico",
        message,
        detail: "Reopen the window without stopping agents or containers. Unsaved form changes and pending attachments may be lost.",
        buttons: ["Reopen window", "Wait"],
        cancelId: 1,
        defaultId: 0,
        noLink: true,
        signal: abort.signal,
      };
      const result = await (win.isVisible() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
      if (!abort.signal.aborted && result.response === 0 && win === this.services.window) this.recover();
    } catch (error) {
      if (!abort.signal.aborted) log.warn("Window recovery dialog failed", error);
    } finally {
      if (this.dialogAbort === abort) this.dialogAbort = undefined;
    }
  }

  recover(automatic = false, center = false): void {
    const s = this.services;
    if (this.stopping || !s.window) return;
    this.clearTimers();
    const sessionId = s.sessions.detachView() ?? this.resume?.sessionId ?? null;
    this.failures = this.failures.filter((at) => Date.now() - at < 60_000);
    const home = this.failures.length > 1;
    this.resume = { profileId: s.activeProfile()?.id ?? null, sessionId: home ? null : sessionId };
    log.info("Reopening window", { automatic, home });
    try {
      this.open(automatic, center);
    } catch (error) {
      log.error("Could not reopen the window", error);
      if (s.window && !s.window.isDestroyed()) void this.offerRecovery(s.window, "The pico window could not be created.");
    }
  }

  private clearTimers(): void {
    this.dialogAbort?.abort();
    this.dialogAbort = undefined;
    clearTimeout(this.loading);
    clearTimeout(this.stalled);
    clearInterval(this.heartbeat);
    clearTimeout(this.scheduled);
    this.stalled = this.scheduled = undefined;
  }

  stop(): void {
    this.stopping = true;
    this.clearTimers();
  }
}

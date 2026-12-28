import { app, dialog, Menu, session } from "electron";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDirs, isWritableDir, rememberDataLocation, resolveDataRoot, resourcesDir } from "./app/paths";
import { SettingsStore } from "./app/settings";
import { WindowManager } from "./app/window-manager";
import { initLog, logger } from "./core/log";
import { registerIpc } from "./ipc/register";
import { Services } from "./services";

// ---------------------------------------------------------------- portable data root (before ready)
const root = resolveDataRoot({ isPackaged: app.isPackaged, appPath: app.getAppPath(), execPath: process.execPath });
// Without any writable data folder, Electron's own paths go to a temporary folder until the user
// has chosen one (the choice dialog needs a running app).
const dirs = appDirs(root.writable ? root.dir : join(tmpdir(), `pico-setup-${process.getuid?.() ?? "user"}`));
initLog(dirs.logs);
const log = logger("main");
app.setPath("userData", dirs.electron);
app.setPath("sessionData", join(dirs.electron, "session"));
app.setPath("logs", dirs.logs);
app.setPath("temp", dirs.tmp);
app.setName("pico");
if (process.getuid?.() === 0) app.commandLine.appendSwitch("no-sandbox");
// Electron locks in the graphics mode before ready. Keep command-line overrides temporary.
const settings = new SettingsStore(dirs.settingsFile);
const gpuDisabledByFlag = app.commandLine.hasSwitch("disable-gpu");
if (gpuDisabledByFlag || !settings.get().hardwareAcceleration) app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) {
  log.info("Another instance owns this data folder or its lock is unavailable");
  app.quit();
} else if (app.commandLine.hasSwitch("recover-window")) {
  // Recovery targets an existing instance. Never start the normal container
  // cleanup if the command was run from a different portable data directory.
  console.error("No running pico instance found for this data folder.");
  app.exit(1);
} else {
  let services: Services | null = null;
  let windows: WindowManager | null = null;
  let quitting = false;

  app.on("second-instance", (_event, argv) => {
    const recover = argv.includes("--recover-window");
    log.info("Another launch requested the window", { recover });
    windows?.activate(recover);
  });

  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      if (root.needsChoice && root.portableCandidate && !(await chooseDataLocation(root.portableCandidate, root.dir, root.writable))) return;
      if (!root.writable) {
        dialog.showErrorBox("pico", `pico cannot write to its data folder ${root.dir}.`);
        app.exit(1);
        return;
      }
      // Strict CSP for the renderer (inline styles are used by React style props).
      session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
        cb({
          responseHeaders: {
            ...details.responseHeaders,
            "Content-Security-Policy": [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws://localhost:* http://localhost:*; object-src 'none'; base-uri 'none'; frame-src 'none'",
            ],
          },
        });
      });
      session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) =>
        cb(permission === "clipboard-sanitized-write" || permission === "notifications"),
      );

      const res = resourcesDir({ isPackaged: app.isPackaged, appPath: app.getAppPath() });
      services = new Services(root, dirs, res, settings, gpuDisabledByFlag);
      const ready = services.init();
      windows = new WindowManager(services, res, ready);
      registerIpc(services, windows, ready);
      windows.start();
      await ready;
      if (!quitting) log.info("pico started", { portable: root.portable, elapsedMs: Math.round(process.uptime() * 1000) });
    })
    .catch((err) => {
      log.error("startup failed", err);
      if (!quitting)
        dialog.showErrorBox(
          "pico",
          "Could not finish starting pico. Check the data folder and the latest startup messages in " + join(dirs.logs, "pico.log") + ".",
        );
      app.exit(1);
    });

  app.on("before-quit", (e) => {
    if (quitting || !services) return;
    e.preventDefault();
    quitting = true;
    windows?.stop();
    const done = () => app.exit(0);
    const timer = setTimeout(done, 12_000);
    services
      .shutdown()
      .catch((err) => log.error("shutdown failed", err))
      .finally(() => {
        clearTimeout(timer);
        done();
      });
  });

  app.on("window-all-closed", () => app.quit());
}

/**
 * The folder next to the AppImage is not writable: let the user pick where pico keeps its data
 * (remembered per AppImage location). Returns false when pico relaunches or quits instead.
 */
async function chooseDataLocation(candidate: string, fallback: string, fallbackWritable: boolean): Promise<boolean> {
  for (;;) {
    const buttons = fallbackWritable ? ["Choose a folder…", `Use ${fallback}`, "Quit"] : ["Choose a folder…", "Quit"];
    const r = await dialog.showMessageBox({
      type: "warning",
      title: "pico",
      message: "pico cannot store its data next to the AppImage",
      detail: `${candidate} is not writable, so pico is not portable from this location.\n\nChoose a folder for pico's data (for example on the same drive)${fallbackWritable ? `, use ${fallback},` : ""} or quit and move the AppImage to a writable folder.`,
      buttons,
      defaultId: 0,
      cancelId: buttons.length - 1,
      noLink: true,
    });
    if (r.response === buttons.length - 1) {
      app.exit(0);
      return false;
    }
    if (fallbackWritable && r.response === 1) {
      try {
        rememberDataLocation(candidate, fallback);
      } catch {
        /* asked again next time */
      }
      return true;
    }
    const pick = await dialog.showOpenDialog({ title: "Folder for pico's data", properties: ["openDirectory", "createDirectory"] });
    const dir = pick.filePaths[0];
    if (pick.canceled || !dir) continue;
    if (!isWritableDir(dir)) {
      await dialog.showMessageBox({ type: "error", message: "That folder is not writable.", buttons: ["OK"] });
      continue;
    }
    const target = join(dir, "pico-data");
    if (!isWritableDir(target)) continue;
    try {
      rememberDataLocation(candidate, target);
    } catch (err) {
      await dialog.showMessageBox({ type: "error", message: `pico cannot remember this choice: ${(err as Error).message}`, buttons: ["OK"] });
      continue;
    }
    // Electron's own paths are set before startup: start again with the chosen folder.
    // From an AppImage, start the AppImage again (the running executable lives in a temporary
    // mount that disappears when this process exits).
    const appImage = process.env.APPIMAGE;
    app.relaunch(appImage ? { execPath: appImage, args: process.argv.slice(1) } : undefined);
    app.exit(0);
    return false;
  }
}

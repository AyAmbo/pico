import { contextBridge, ipcRenderer, webFrame, webUtils, type IpcRendererEvent } from "electron";
import { IPC_EVENT_CHANNELS, IPC_REQUEST_CHANNELS, type PicoApi } from "@shared/ipc";

const requests = new Set<string>(IPC_REQUEST_CHANNELS);
const events = new Set<string>(IPC_EVENT_CHANNELS);

// Internal to this window. The page has no API to send arbitrary IPC.
ipcRenderer.on("pico:window-ping", () => ipcRenderer.send("pico:window-pong"));

function cleanError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(msg.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
}

const api: PicoApi = {
  async invoke(channel, payload) {
    if (!requests.has(channel)) throw new Error(`Blocked IPC channel ${channel}`);
    try {
      return await ipcRenderer.invoke(channel, payload);
    } catch (err) {
      throw cleanError(err);
    }
  },
  on(channel, listener) {
    if (!events.has(channel)) throw new Error(`Blocked IPC event ${channel}`);
    const wrapped = (_e: IpcRendererEvent, payload: unknown) => listener(payload as never);
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
  zoomFactor: () => webFrame.getZoomFactor(),
  pathForFile(file: File) {
    return webUtils.getPathForFile(file);
  },
};

contextBridge.exposeInMainWorld("pico", api);

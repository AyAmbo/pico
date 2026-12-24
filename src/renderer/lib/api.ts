import type { IpcEventChannel, IpcEvents, IpcPayload, IpcRequestChannel, IpcResult, PicoApi } from "@shared/ipc";
import { toast } from "../stores/ui";

declare global {
  interface Window {
    pico: PicoApi;
  }
}

export function invoke<C extends IpcRequestChannel>(channel: C, payload: IpcPayload<C>): Promise<IpcResult<C>> {
  return window.pico.invoke(channel, payload);
}

/** invoke + error toast; resolves to undefined on failure. */
export async function call<C extends IpcRequestChannel>(channel: C, payload: IpcPayload<C>, errorTitle?: string): Promise<IpcResult<C> | undefined> {
  try {
    return await window.pico.invoke(channel, payload);
  } catch (err) {
    toast("error", errorTitle ?? "Something went wrong", (err as Error).message);
    return undefined;
  }
}

export function on<E extends IpcEventChannel>(channel: E, listener: (payload: IpcEvents[E]) => void): () => void {
  return window.pico.on(channel, listener);
}

export function pathForFile(file: File): string {
  return window.pico.pathForFile(file);
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast("success", "Copied to clipboard");
  } catch {
    toast("error", "Could not copy");
  }
}

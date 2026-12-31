import { randomUUID } from "node:crypto";
import { shell, type WebContents } from "electron";
import type { IpcEvents } from "@shared/ipc";

// Keep the destination in the main process. A reply can approve only the
// link currently displayed in that window, and only once.
const pending = new WeakMap<WebContents, IpcEvents["app:externalLink"]>();

export function requestExternalLink(contents: WebContents, raw: string): boolean {
  const url = raw.length <= 4000 && /^https?:\/\//i.test(raw) ? URL.parse(raw) : null;
  if (!url || url.username || url.password) return false;
  if (!pending.has(contents) && !contents.isDestroyed() && !contents.isCrashed()) {
    const request = { id: randomUUID(), url: url.href };
    contents.send("app:externalLink", request);
    pending.set(contents, request);
  }
  return true;
}

export async function answerExternalLink(contents: WebContents, id: string, open: boolean): Promise<void> {
  const request = pending.get(contents);
  if (!request || request.id !== id) return;
  pending.delete(contents);
  if (open !== true || contents.isDestroyed() || contents.isCrashed()) return;
  try {
    await shell.openExternal(request.url);
  } catch {
    // Browser errors can include the full URL, including private query parameters.
    throw new Error("Check your default browser and try again.");
  }
}

export function bindExternalLinks(contents: WebContents): void {
  contents.on("did-navigate", () => pending.delete(contents));
  contents.setWindowOpenHandler(({ url }) => {
    requestExternalLink(contents, url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (url === contents.getURL()) return;
    event.preventDefault();
    requestExternalLink(contents, url);
  });
}

import type { MouseEvent } from "react";
import { call } from "./api";

function requestLink(url: string) {
  void call("app:openExternal", { url }, "Could not open link");
}

export function clickWebLink(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
  requestLink(event.currentTarget.href);
}

// xterm treats explicitly marked terminal hyperlinks and plain URLs separately.
export const terminalLinks = {
  activate: (_event: globalThis.MouseEvent, url: string) => requestLink(url),
};

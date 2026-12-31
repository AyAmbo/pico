import { shell, type WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcEvents } from "@shared/ipc";
import { answerExternalLink, requestExternalLink } from "../../src/main/app/external-links";

vi.mock("electron", () => ({ shell: { openExternal: vi.fn() } }));

function windowStub() {
  const send = vi.fn<(channel: string, link: IpcEvents["app:externalLink"]) => void>();
  const contents = { isDestroyed: () => false, isCrashed: () => false, send } as unknown as WebContents;
  return { contents, send };
}

describe("external link confirmation", () => {
  beforeEach(() => vi.clearAllMocks());

  it("accepts only a valid web destination without embedded credentials", () => {
    const { contents, send } = windowStub();
    for (const raw of ["file:///etc/hosts", "javascript:void(0)", "https://", "https://user:pass@example.org", "https://example.org/" + "a".repeat(4000)]) {
      expect(requestExternalLink(contents, raw)).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("binds one approval to the exact address shown in the requesting window", async () => {
    const { contents, send } = windowStub();
    requestExternalLink(contents, "HTTPS://Example.org:443/a b?q=1#test");
    requestExternalLink(contents, "https://example.org/different");
    expect(send).toHaveBeenCalledTimes(1);
    const { id, url } = send.mock.calls[0]![1];
    expect(url).toBe("https://example.org/a%20b?q=1#test");
    await answerExternalLink(windowStub().contents, id, true);
    await answerExternalLink(contents, "unrelated", true);
    expect(shell.openExternal).not.toHaveBeenCalled();
    await answerExternalLink(contents, id, true);
    await answerExternalLink(contents, id, true);
    expect(shell.openExternal).toHaveBeenCalledExactlyOnceWith(url);
  });

  it("discards canceled requests and keeps browser errors free of private URL parameters", async () => {
    const { contents, send } = windowStub();
    const url = "https://example.org/path?private=value";
    requestExternalLink(contents, url);
    const first = send.mock.calls[0]![1].id;
    await answerExternalLink(contents, first, false);
    requestExternalLink(contents, url);
    await answerExternalLink(contents, first, true);
    expect(shell.openExternal).not.toHaveBeenCalled();
    vi.mocked(shell.openExternal).mockRejectedValueOnce(new Error(url));
    await expect(answerExternalLink(contents, send.mock.calls[1]![1].id, true)).rejects.toThrow("Check your default browser and try again.");
  });
});

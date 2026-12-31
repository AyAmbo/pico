import { useEffect, useId, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { IpcEvents } from "@shared/ipc";
import { call, on } from "../lib/api";
import { toast } from "../stores/ui";
import { Modal } from "./primitives";

export function ExternalLinkDialog() {
  const [link, setLink] = useState<IpcEvents["app:externalLink"]>();
  const [copiedId, setCopiedId] = useState<string>();
  const description = useId();
  useEffect(() => on("app:externalLink", setLink), []);
  if (!link) return null;

  const { id, url } = link;
  const { origin } = new URL(url);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
    } catch {
      toast("error", "Could not copy link");
    }
  };
  const answer = (open: boolean) => {
    setLink(undefined);
    void call("app:answerExternalLink", { id, open }, "Could not open link");
  };
  return (
    <Modal
      title="Open external link?"
      icon={<ExternalLink size={18} className="accent-text" />}
      describedBy={description}
      onClose={() => answer(false)}
      footer={
        <>
          <button className="btn ghost" aria-live="polite" onClick={copy}>
            {copiedId === id ? <Check size={15} /> : <Copy size={15} />}
            {copiedId === id ? "Copied" : "Copy link"}
          </button>
          <div className="grow" />
          <button className="btn" data-initial-focus onClick={() => answer(false)}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => answer(true)}>
            Open in browser
          </button>
        </>
      }
    >
      <div id={description}>
        Only open this link if you trust the destination.
        <div className="external-link-url mono" dir="ltr">
          <strong>{origin}</strong>
          {url.slice(origin.length)}
        </div>
      </div>
    </Modal>
  );
}

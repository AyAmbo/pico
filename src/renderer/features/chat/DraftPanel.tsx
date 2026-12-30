import { useEffect, useState } from "react";
import { Modal } from "../../components/primitives";
import { invoke } from "../../lib/api";
import { possibleSecret, promptSources } from "@shared/drafts";
import { useApp } from "../../stores/app";
import type { ImageContent } from "@shared/types";

export function DraftPanel({
  sessionId,
  text,
  images,
  update,
  remove,
  close,
}: {
  sessionId: string;
  text: string;
  images: ImageContent[];
  update: (text: string | ((current: string) => string)) => void;
  remove: (index: number) => void;
  close: () => void;
}) {
  const profileId = useApp((s) => s.state!.activeProfile!.id);
  const persist = useApp((s) => s.state!.settings.persistStashes);
  const [items, set] = useState<string[]>(),
    [error, fail] = useState("");
  const [pending, wait] = useState(false);
  const sources = promptSources(text);
  const secret = possibleSecret(text);
  useEffect(() => {
    void invoke("session:stashes", { sessionId, profileId }).then(set, (e) => fail(e.message));
  }, [sessionId, profileId]);
  async function save(next: string[], draft?: string) {
    wait(true);
    try {
      set(await invoke("session:stashes", { sessionId, profileId, items: next }));
      if (draft !== undefined) update((current) => (draft ? [current, draft].filter(Boolean).join("\n\n") : current === text ? "" : current));
      fail("");
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title="Draft and attachments" onClose={close}>
      <div className="col" style={{ gap: 10 }}>
        <textarea className="input" rows={6} data-initial-focus aria-label="Draft preview" value={text} onChange={(e) => update(e.target.value)} />
        {secret && <p role="alert">Possible credential. Remove it before stashing. Local checks can miss secrets.</p>}
        <span className="muted">
          {text.length.toLocaleString()} characters · {sources.length} references or excerpts · {images.length} images
        </span>
        {sources.map((item) => (
          <div className="row" key={item.start}>
            <span className="ellipsis grow" title={item.value}>
              {item.label}
            </span>
            <button className="btn xs" onClick={() => update(text.slice(0, item.start) + text.slice(item.end))}>
              Remove
            </button>
          </div>
        ))}
        {images.map((img, i) => (
          <div className="row" key={i}>
            <img width={48} height={48} style={{ objectFit: "contain" }} src={"data:" + img.mimeType + ";base64," + img.data} alt="" />
            <span className="grow">
              Image {i + 1} · {img.mimeType}
            </span>
            <button className="btn xs" onClick={() => remove(i)}>
              Remove
            </button>
          </div>
        ))}
        <span className="muted">Removing a file reference leaves the uploaded file in the workspace.</span>
        <div className="row wrap">
          <b className="grow">Text stashes · {persist ? "saved in session" : "until quit"}</b>
          <button className="btn sm" disabled={pending || !items || !text.trim() || secret} onClick={() => void save([text, ...items!], "")}>
            Stash draft
          </button>
        </div>
        {images.length > 0 && <span className="muted">Images stay attached to the current draft.</span>}
        {items?.map((t, i) => (
          <div className="row wrap" key={i}>
            <span title={t} className="grow ellipsis" style={{ flexBasis: 120 }}>
              {t}
            </span>
            <button
              className="btn xs"
              disabled={pending}
              onClick={() =>
                void save(
                  items.filter((_, j) => i !== j),
                  t,
                )
              }
            >
              Restore
            </button>
            <button className="btn xs" disabled={pending} onClick={() => void save(items.filter((_, j) => i !== j))}>
              Delete
            </button>
          </div>
        ))}
        {error && <div role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

export function PasteReview({ initial, close, insert }: { initial: string; close: () => void; insert: (text: string) => void }) {
  const [value, set] = useState(initial);
  const risky = possibleSecret(value);
  return (
    <Modal
      title="Review pasted text"
      onClose={close}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button className="btn" disabled={!value || risky} onClick={() => insert("> [Paste]\n> " + value.replaceAll("\n", "\n> ") + "\n")}>
            Insert as excerpt
          </button>
          <button className="btn primary" disabled={!value} onClick={() => insert(value)}>
            Insert text
          </button>
        </>
      }
    >
      {risky && <p role="alert">Possible credential. Edit it out before sharing. Local checks can miss secrets.</p>}
      <textarea
        data-initial-focus
        className="input mono"
        rows={10}
        style={{ width: "100%" }}
        aria-label="Paste preview"
        value={value}
        onChange={(e) => set(e.target.value)}
      />
      <span className="muted">{value.length.toLocaleString()} characters · Inserting only changes your draft.</span>
    </Modal>
  );
}

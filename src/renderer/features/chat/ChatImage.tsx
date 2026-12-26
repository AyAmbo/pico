import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Minus, Plus, Scan } from "lucide-react";
import type { ChatImageContent } from "@shared/types";
import { invoke } from "../../lib/api";
import { Modal } from "../../components/primitives";

type Preview = { src: string; alt: string; trigger: HTMLButtonElement };
const OpenImage = createContext<((preview: Preview) => void) | null>(null);
const ImageSession = createContext("");

export function ChatImageScope({ sessionId, children }: { sessionId: string; children: ReactNode }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  return (
    <OpenImage.Provider value={setPreview}>
      <ImageSession.Provider value={sessionId}>{children}</ImageSession.Provider>
      {preview && (
        <ImageViewer
          src={preview.src}
          alt={preview.alt}
          onClose={() => {
            setPreview(null);
            preview.trigger.focus();
          }}
        />
      )}
    </OpenImage.Provider>
  );
}

function imageSource(image: { mimeType: string; data: string }) {
  // Some extensions include the data URI header in the base64 field.
  const data = image.data.replace(/^data:image\/[\w.+-]+;base64,/i, "");
  const type = /^image\/[\w.+-]+$/i.test(image.mimeType) ? image.mimeType : "image/png";
  return `data:${type};base64,${data}`;
}
export function MessageImage({ image, alt }: { image: ChatImageContent; alt: string }) {
  return "ref" in image ? <StoredImage key={image.ref} imageRef={image.ref} alt={alt} /> : <ChatImage src={imageSource(image)} alt={alt} />;
}

function PreviewError({ retry, children }: { retry: () => void; children: ReactNode }) {
  return (
    <span className="preview-error">
      {children}
      <button className="btn xs" onClick={retry}>
        Retry preview
      </button>
    </span>
  );
}

/** Retain full screenshot data only for nearby thumbnails and the open viewer. */
function StoredImage({ imageRef, alt }: { imageRef: string; alt: string }) {
  const sessionId = useContext(ImageSession);
  const slot = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => setVisible(!!entries.at(-1)?.isIntersecting), { rootMargin: "320px" });
    observer.observe(slot.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setSrc(null);
    setFailed(false);
    if (!visible) return;
    let active = true;
    void invoke("session:image", { sessionId, ref: imageRef }).then(
      (image) => {
        if (active) setSrc(imageSource(image));
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, imageRef, visible, attempt]);
  const retry = () => setAttempt((n) => n + 1);
  return (
    <span ref={slot} className="stored-image muted">
      {src ? (
        <ChatImage key={attempt} src={src} alt={alt} reload={retry} />
      ) : failed ? (
        <PreviewError retry={retry}>Image unavailable</PreviewError>
      ) : (
        <span>Loading preview…</span>
      )}
    </span>
  );
}

export function ChatImage({ src, alt, reload }: { src: string; alt: string; reload?: () => void }) {
  const open = useContext(OpenImage);
  const [failed, setFailed] = useState<string>();
  if (failed === src)
    return (
      <PreviewError
        retry={() => {
          setFailed(undefined);
          reload?.();
        }}
      >
        Invalid or unsupported image
      </PreviewError>
    );
  // StoredImage already decides when to load. A second lazy-loading boundary
  // can strand a newly visible thumbnail in a previously hidden panel.
  const image = <img src={src} alt={alt} onError={() => setFailed(src)} decoding="async" />;
  if (!open) return image;
  return (
    <button
      type="button"
      className="chat-image-button"
      aria-label={`Enlarge ${alt.toLowerCase()}`}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        open({ src, alt, trigger: event.currentTarget });
      }}
    >
      {image}
    </button>
  );
}

function ImageViewer({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => stage.current?.focus(), []);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const zoomBy = (factor: number) => setZoom((z) => Math.min(12, Math.max(0.25, z * factor)));

  return (
    <Modal title={alt} onClose={onClose} className="chat-image-modal">
      <div className="chat-image-controls row">
        <button className="icon-btn sm" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.25)}>
          <Minus size={16} />
        </button>
        <span className="mono" aria-live="polite">
          {Math.round(zoom * 100)}% of fit
        </span>
        <button className="icon-btn sm" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          <Plus size={16} />
        </button>
        <button
          className="btn sm"
          onClick={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
        >
          <Scan size={14} /> Fit
        </button>
      </div>
      <div
        ref={stage}
        className="chat-image-stage"
        onWheel={(e) => {
          if (e.deltaY) zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12);
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
        }}
        onPointerMove={(e) => {
          if (drag.current && e.isPrimary) setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        tabIndex={0}
        aria-label="Image canvas. Drag or use arrow keys to pan. Plus and minus zoom."
        onKeyDown={(e) => {
          const directions: Record<string, [number, number]> = { ArrowLeft: [-32, 0], ArrowRight: [32, 0], ArrowUp: [0, -32], ArrowDown: [0, 32] };
          const direction = directions[e.key];
          if (direction) {
            e.preventDefault();
            setPan(({ x, y }) => ({ x: x + direction[0], y: y + direction[1] }));
          } else if (e.key === "+" || e.key === "-") {
            e.preventDefault();
            zoomBy(e.key === "+" ? 1.25 : 1 / 1.25);
          }
        }}
      >
        <img src={src} alt={alt} draggable={false} style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }} />
      </div>
    </Modal>
  );
}

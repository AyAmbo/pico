// Promise-based confirm / prompt dialogs rendered through a tiny global store.
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Modal } from "./primitives";

interface DialogReq {
  id: number;
  kind: "confirm" | "prompt";
  title: string;
  message?: string;
  confirmLabel?: string;
  danger?: boolean;
  defaultValue?: string;
  placeholder?: string;
  resolve: (v: string | boolean | null) => void;
}

const useDialogs = create<{ queue: DialogReq[]; push(d: DialogReq): void; pop(id: number): void }>((set) => ({
  queue: [],
  push: (d) => set((s) => ({ queue: [...s.queue, d] })),
  pop: (id) => set((s) => ({ queue: s.queue.filter((d) => d.id !== id) })),
}));

let seq = 0;

export function confirmDialog(opts: { title: string; message?: string; confirmLabel?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => useDialogs.getState().push({ id: ++seq, kind: "confirm", ...opts, resolve: (v) => resolve(v === true) }));
}

export function promptDialog(opts: {
  title: string;
  message?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
}): Promise<string | null> {
  return new Promise((resolve) =>
    useDialogs.getState().push({ id: ++seq, kind: "prompt", ...opts, resolve: (v) => resolve(typeof v === "string" ? v : null) }),
  );
}

function DialogView({ d }: { d: DialogReq }) {
  const [value, setValue] = useState(d.defaultValue ?? "");
  const input = useRef<HTMLInputElement>(null);
  const confirmBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (d.kind === "prompt") input.current?.select();
    else confirmBtn.current?.focus();
  }, [d.kind]);
  const close = (v: string | boolean | null) => {
    useDialogs.getState().pop(d.id);
    d.resolve(v);
  };
  return (
    <Modal
      title={d.title}
      onClose={() => close(d.kind === "confirm" ? false : null)}
      footer={
        <>
          <button className="btn" onClick={() => close(d.kind === "confirm" ? false : null)}>
            Cancel
          </button>
          <button ref={confirmBtn} className={`btn ${d.danger ? "danger solid" : "primary"}`} onClick={() => close(d.kind === "confirm" ? true : value)}>
            {d.confirmLabel ?? (d.kind === "confirm" ? "Confirm" : "Save")}
          </button>
        </>
      }
    >
      {d.message && <p style={{ marginTop: 0, color: "var(--text-2)", whiteSpace: "pre-wrap" }}>{d.message}</p>}
      {d.kind === "prompt" && (
        <input
          ref={input}
          className="input"
          style={{ width: "100%" }}
          value={value}
          placeholder={d.placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && close(value)}
        />
      )}
    </Modal>
  );
}

export function DialogHost() {
  const queue = useDialogs((s) => s.queue);
  const d = queue[0];
  return d ? <DialogView key={d.id} d={d} /> : null;
}

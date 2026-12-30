import { createContext, useContext, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";

/** Only the narrow layout uses slide-over panels. The covered content is inert in CSS. */
export function containOverlayTab(event: React.KeyboardEvent<HTMLElement>) {
  const panel = event.currentTarget;
  if (event.key !== "Tab" || !panel.contains(event.target as Node) || getComputedStyle(panel).position !== "absolute") return;
  const controls = Array.from(panel.querySelectorAll<HTMLElement>("button,input,textarea,select,a[href],[tabindex]")).filter(
    (el) => el.tabIndex >= 0 && !el.matches(":disabled") && el.checkVisibility(),
  );
  const first = controls[0],
    last = controls.at(-1);
  if (!first || !last) return;
  if (event.target === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <span className="logo" style={{ width: size, height: size, fontSize: size * 0.62 }} aria-hidden>
      π
    </span>
  );
}

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`toggle${on ? " on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
    />
  );
}

export interface SegOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  className?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size,
  className,
  label,
}: {
  value: T;
  options: SegOption<T>[];
  onChange: (v: T) => void;
  size?: "sm";
  className?: string;
  label: string;
}) {
  return (
    <div className={`segmented${size ? ` ${size}` : ""}${className ? ` ${className}` : ""}`} role="radiogroup" aria-label={label}>
      {options.map((o, index) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          tabIndex={value === o.value || (index === 0 && !options.some((o) => o.value === value)) ? 0 : -1}
          onKeyDown={(e) => {
            const delta = ["ArrowRight", "ArrowDown"].includes(e.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 0;
            if (!delta) return;
            e.preventDefault();
            const next = (index + delta + options.length) % options.length;
            e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
            onChange(options[next]!.value);
          }}
          aria-checked={value === o.value}
          title={o.title}
          className={`${value === o.value ? "on " : ""}${o.className ?? ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const DialogRoot = createContext<RefObject<HTMLDialogElement | null> | null>(null);

export function Modal({
  title,
  onClose,
  children,
  footer,
  wide,
  icon,
  className,
  describedBy,
}: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  icon?: ReactNode;
  className?: string;
  describedBy?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  // A native modal makes the rest of the window inert, including earlier
  // dialogs. Closing it restores focus to the control that opened it.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    return () => dialog.close();
  }, []);
  return createPortal(
    <dialog
      ref={ref}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      onCancel={(e) => {
        e.preventDefault();
        // A nested viewer's cancel event also travels through its React portal.
        e.stopPropagation();
        onClose();
      }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <DialogRoot.Provider value={ref}>
        <div className={`modal${wide ? " wide" : ""}${className ? ` ${className}` : ""}`}>
          <div className="modal-head">
            {icon}
            <h2 id={titleId}>{title}</h2>
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
          <div className="modal-body">{children}</div>
          {footer && <div className="modal-foot">{footer}</div>}
        </div>
      </DialogRoot.Provider>
    </dialog>,
    document.body,
  );
}

export interface MenuItem {
  detail?: string;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  kbd?: string;
  separator?: boolean;
  heading?: boolean;
}

/** Floating menu anchored to a point or element rect; closes on outside click / Escape. */
export function Menu({
  anchor,
  items,
  onClose,
  align = "start",
}: {
  anchor: DOMRect | { x: number; y: number };
  items: MenuItem[];
  onClose: () => void;
  align?: "start" | "end";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const dialog = useContext(DialogRoot);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const menu = ref.current!;
    (menu.querySelector<HTMLButtonElement>("button:enabled") ?? menu).focus({ preventScroll: true });
    return () => {
      if (menu.contains(document.activeElement) && trigger instanceof HTMLElement) trigger.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const menu = ref.current;
    if (menu && (document.activeElement === menu || document.activeElement === document.body))
      menu.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
  }, [items]);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: -9999, top: -9999 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const isRect = "width" in anchor;
    let left = isRect ? (align === "end" ? anchor.right - w : anchor.left) : anchor.x;
    let top = isRect ? anchor.bottom + 6 : anchor.y;
    if (left + w > window.innerWidth - 8) left = window.innerWidth - w - 8;
    if (top + h > window.innerHeight - 8) top = Math.max(8, (isRect ? anchor.top - 6 : anchor.y) - h);
    setPos({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [anchor, align, items.length]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  return createPortal(
    <div
      className="menu"
      ref={ref}
      style={pos}
      role="menu"
      tabIndex={-1}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") e.preventDefault();
          onClose();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
        const i = buttons.indexOf(e.target as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : i + (e.key === "ArrowDown" ? 1 : -1);
        buttons[(next + buttons.length) % buttons.length]?.focus();
      }}
    >
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : it.heading ? (
          <div key={i} className="menu-label">
            {it.label}
          </div>
        ) : (
          <button
            key={i}
            role="menuitem"
            className={`menu-item${it.danger ? " danger" : ""}`}
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
          >
            {it.icon}
            <span className="ellipsis grow" title={it.detail ? it.label : undefined}>
              {it.label}
              {it.detail && (
                <small aria-hidden="true" className="muted" style={{ display: "block", whiteSpace: "normal", overflowWrap: "anywhere" }}>
                  {it.detail}
                </small>
              )}
            </span>
            {it.kbd && <span className="kbd">{it.kbd}</span>}
          </button>
        ),
      )}
    </div>,
    dialog?.current ?? document.body,
  );
}

/** Hook for a menu opened from a button. */
export function useMenu() {
  const [anchor, setAnchor] = useState<DOMRect | { x: number; y: number } | null>(null);
  return {
    anchor,
    openAt: (el: HTMLElement) => setAnchor(el.getBoundingClientRect()),
    openPoint: (x: number, y: number) => setAnchor({ x, y }),
    close: () => setAnchor(null),
  };
}

export function Spinner() {
  return <span className="spinner" aria-label="Loading" />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <div style={{ fontWeight: 600, color: "var(--text-2)" }}>{title}</div>
      {children}
    </div>
  );
}

export function Stat({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

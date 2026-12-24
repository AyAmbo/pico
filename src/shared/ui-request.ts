// Validation of extension UI requests (they come from pi, which runs inside the untrusted container).
import type { ExtensionUiRequest } from "./types";

const text = (v: unknown, max: number): string | undefined => (typeof v === "string" ? v.slice(0, max) : undefined);

/** A well-formed dialog request, or null when the record is malformed. */
export function sanitizeUiRequest(rec: Record<string, unknown>): ExtensionUiRequest | null {
  const id = typeof rec.id === "string" && rec.id.length > 0 && rec.id.length <= 200 ? rec.id : null;
  if (!id) return null;
  // Approval titles carry the tool input as JSON (bounded by the bridge), so the cap is generous.
  const title = text(rec.title, 512 * 1024) ?? "";
  const timeout = typeof rec.timeout === "number" && Number.isFinite(rec.timeout) && rec.timeout > 0 ? Math.min(rec.timeout, 24 * 3600_000) : undefined;
  const message = text(rec.message, 100_000);
  switch (rec.method) {
    case "select": {
      if (!Array.isArray(rec.options)) return null;
      const options = rec.options
        .filter((o): o is string => typeof o === "string")
        .slice(0, 1000)
        .map((o) => o.slice(0, 4000));
      return { id, method: "select", title, options, timeout, message };
    }
    case "confirm":
      return { id, method: "confirm", title, message, timeout };
    case "input":
      return { id, method: "input", title, placeholder: text(rec.placeholder, 4000), timeout };
    case "editor":
      return { id, method: "editor", title, prefill: text(rec.prefill, 4 * 1024 * 1024) };
    default:
      return null;
  }
}

/** Widget lines from setWidget (array of strings, bounded). */
export function sanitizeWidgetLines(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.slice(0, 200).map((l) => (typeof l === "string" ? l.slice(0, 2000) : ""));
}

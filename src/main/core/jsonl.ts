// Strict JSONL framing: split only on LF (never on U+2028/U+2029 like readline does).
import { StringDecoder } from "node:string_decoder";

export class JsonlDecoder {
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  /** Inside an oversized record: drop everything up to its terminating LF. */
  private discarding = false;

  /** Records longer than this are dropped (the stream comes from an untrusted container). */
  static readonly MAX_RECORD = 64 * 1024 * 1024;

  constructor(
    private readonly onRecord: (value: unknown) => void,
    private readonly onError?: (line: string, err: unknown) => void,
    private readonly maxRecord = JsonlDecoder.MAX_RECORD,
  ) {}

  push(chunk: Buffer | string): void {
    let text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    while (text.length) {
      const nl = text.indexOf("\n");
      const piece = nl < 0 ? text : text.slice(0, nl);
      text = nl < 0 ? "" : text.slice(nl + 1);
      if (!this.discarding) {
        if (this.buffer.length + piece.length > this.maxRecord) {
          this.onError?.((this.buffer + piece.slice(0, 200)).slice(0, 200), new Error("record too large"));
          this.buffer = "";
          this.discarding = true;
        } else {
          this.buffer += piece;
        }
      }
      if (nl < 0) break;
      // End of a record.
      const line = this.buffer.endsWith("\r") ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = "";
      if (this.discarding) {
        this.discarding = false;
        continue;
      }
      if (!line.trim()) continue;
      try {
        this.onRecord(JSON.parse(line));
      } catch (err) {
        this.onError?.(line.slice(0, 200), err);
      }
    }
  }

  end(): void {
    this.push(this.decoder.end());
    if (this.buffer.trim() || this.discarding) this.push("\n");
  }
}

/** Parse a whole JSONL text; incomplete trailing line is returned as `rest`. */
export function parseJsonl<T = unknown>(text: string): { records: T[]; rest: string } {
  const records: T[] = [];
  const lastNl = text.lastIndexOf("\n");
  const complete = lastNl >= 0 ? text.slice(0, lastNl) : "";
  const rest = lastNl >= 0 ? text.slice(lastNl + 1) : text;
  for (const raw of complete.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line.trim()) continue;
    try {
      records.push(JSON.parse(line) as T);
    } catch {
      /* skip corrupt line */
    }
  }
  return { records, rest };
}

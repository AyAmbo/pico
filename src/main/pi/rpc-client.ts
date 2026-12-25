import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { JsonlDecoder } from "../core/jsonl";

export interface RpcResponse<T = unknown> {
  id?: string;
  type: "response";
  command: string;
  success: boolean;
  data?: T;
  error?: string;
}

export type RpcRecord = { type: string; [key: string]: unknown };

interface Pending {
  resolve: (r: RpcResponse) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout | null;
}

export class RpcError extends Error {}

/**
 * JSONL client for the shared SDK session in a child process
 * (local node or `podman exec -i`).
 *
 * Events:
 *   "event"     (record)   session events (agent_start, message_update, …)
 *   "ui"        (record)   extension_ui_request
 *   "stderr"    (string)
 *   "exit"      (code, signal)
 */
export class RpcClient extends EventEmitter {
  private seq = 0;
  private pending = new Map<string, Pending>();
  private closed = false;
  private stderrTail = "";

  constructor(private readonly child: ChildProcess) {
    super();
    const decoder = new JsonlDecoder(
      (rec) => this.onRecord(rec as RpcRecord),
      (line) => this.emit("stderr", `[unparsable stdout] ${line.slice(0, 200)}`),
    );
    child.stdout?.on("data", (d: Buffer) => decoder.push(d));
    child.stdout?.on("end", () => decoder.end());
    child.stderr?.on("data", (d: Buffer) => {
      const s = d.toString();
      this.stderrTail = (this.stderrTail + s).slice(-4000);
      this.emit("stderr", s);
    });
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (this.closed) return;
      this.closed = true;
      for (const [, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new RpcError(`pi exited (${code ?? signal}) ${this.stderrTail.slice(-400)}`));
      }
      this.pending.clear();
      this.emit("exit", code, signal);
    };
    child.once("exit", finish);
    child.once("close", finish);
    child.on("error", (err) => {
      this.stderrTail = (this.stderrTail + err.message).slice(-4000);
      this.emit("stderr", err.message);
      if (!child.pid) finish(null, null);
    });
    child.stdin?.on("error", () => {
      /* EPIPE after exit is handled by the exit handler */
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get lastStderr(): string {
    return this.stderrTail;
  }

  private onRecord(rec: RpcRecord): void {
    if (rec.type === "response") {
      const r = rec as unknown as RpcResponse;
      if (r.id && this.pending.has(r.id)) {
        const p = this.pending.get(r.id) as Pending;
        this.pending.delete(r.id);
        if (p.timer) clearTimeout(p.timer);
        p.resolve(r);
      } else {
        this.emit("orphan", r);
      }
      return;
    }
    if (rec.type === "extension_ui_request") {
      this.emit("ui", rec);
      return;
    }
    this.emit("event", rec);
  }

  private write(obj: unknown): void {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed) throw new RpcError("pi is not running");
    this.child.stdin.write(`${JSON.stringify(obj)}\n`);
  }

  /** Send a command and wait for its response. Rejects on `success: false`. */
  async call<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<T> {
    const r = await this.request<T>(type, params, timeoutMs);
    if (!r.success) throw new RpcError(r.error ?? `${type} failed`);
    return r.data as T;
  }

  request<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs = 60_000): Promise<RpcResponse<T>> {
    // A caller-supplied id is kept (pi echoes it on bash_execution_update events).
    const id = typeof params.id === "string" && params.id && !this.pending.has(params.id) ? params.id : `p${++this.seq}`;
    return new Promise<RpcResponse<T>>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new RpcError(`${type} timed out after ${timeoutMs} ms`));
            }, timeoutMs)
          : null;
      this.pending.set(id, { resolve: resolve as (r: RpcResponse) => void, reject, timer });
      try {
        this.write({ ...params, id, type });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  picoReply(id: string, value: unknown, error?: string): void {
    this.write({ type: "pico_reply", id, value, error });
  }

  /** Terminal frames are fire-and-forget, like extension UI responses. */
  terminal(type: "terminal_input" | "terminal_resize" | "terminal_visible", params: Record<string, unknown>): void {
    this.write({ ...params, type });
  }

  /** Answer an extension UI dialog. */
  respondUi(id: string, response: Record<string, unknown>): void {
    this.write({ type: "extension_ui_response", id, ...response });
  }

  /** Close stdin (orderly shutdown request). */
  shutdown(): void {
    try {
      this.child.stdin?.end();
    } catch {
      /* already closed */
    }
  }
}

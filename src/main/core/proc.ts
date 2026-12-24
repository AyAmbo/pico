import { spawn, type SpawnOptions } from "node:child_process";

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunOptions extends SpawnOptions {
  timeoutMs?: number;
  input?: string;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  maxBuffer?: number;
}

/** Run a command and capture its output (no shell). */
export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const { timeoutMs, input, onStdout, onStderr, maxBuffer = 32 * 1024 * 1024, ...spawnOpts } = opts;
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    const child = spawn(cmd, args, { ...spawnOpts, stdio: ["pipe", "pipe", "pipe"] });
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
          setTimeout(() => child.kill("SIGKILL"), 3000).unref();
        }, timeoutMs)
      : null;
    child.stdout?.on("data", (d: Buffer) => {
      const s = d.toString();
      if (stdout.length < maxBuffer) stdout += s;
      onStdout?.(s);
    });
    child.stderr?.on("data", (d: Buffer) => {
      const s = d.toString();
      if (stderr.length < maxBuffer) stderr += s;
      onStderr?.(s);
    });
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    child.on("error", (err) => {
      stderr += String(err.message);
      finish(null);
    });
    child.on("close", (code) => finish(code));
    child.stdin?.on("error", () => {
      /* a command may exit before reading stdin */
    });
    if (input !== undefined) child.stdin?.end(input);
    else child.stdin?.end();
  });
}

export async function which(cmd: string): Promise<string | null> {
  const r = await run("sh", ["-c", `command -v ${cmd}`], { timeoutMs: 5000 });
  const p = r.stdout.trim();
  return r.code === 0 && p ? p : null;
}

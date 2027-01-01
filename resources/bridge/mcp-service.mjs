// PID 1 of one disposable companion. The controller supplies the command once
// over stdin. Connecting clients speak MCP only and cannot select a command.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { rmSync } from "node:fs";
const input = createInterface({ input: process.stdin });
input.once("close", () => process.exit(0));
process.once("SIGTERM", () => process.exit(0));
input.once("line", (line) => {
  const { command, args, cwd, env } = JSON.parse(line);
  const path = "/channel/server.sock";
  rmSync(path, { force: true });
  process.once("exit", () => {
    try {
      rmSync(path, { force: true });
    } catch {
      // The next start also removes stale sockets after a forced stop.
    }
  });
  const server = createServer((socket) => {
    const child = spawn(command, args, {
      cwd: cwd || "/tmp",
      env: { ...process.env, PATH: "/opt/pico-npm/bin:/opt/pico-python/bin:" + process.env.PATH, ...env },
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
    });
    const close = () => socket.destroy();
    child.on("error", close);
    child.stdin.on("error", close);
    socket.on("error", close);
    socket.once("close", () => {
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          /* exited */
        }
    });
    socket.pipe(child.stdin);
    child.stdout.pipe(socket);
  });
  server.maxConnections = 1;
  server.listen(path, () => process.stdout.write("ready\n"));
});

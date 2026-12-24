import { spawn } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import type { PortForward, PortForwardStatus } from "@shared/types";

// Run inside the selected container. Either loopback address can host a development server.
const relay = `
const { connect } = require("node:net");
const port = Number(process.argv[1]);
function open(host) {
  const stream = connect({ host, port });
  let connected = false;
  stream.once("error", () => {
    if (!connected && host === "127.0.0.1") return open("::1");
    process.exit(1);
  });
  stream.once("connect", () => {
    connected = true;
    process.stdin.once("error", () => stream.destroy());
    process.stdout.once("error", () => stream.destroy());
    process.stdin.pipe(stream);
    stream.pipe(process.stdout, { end: false });
    // Podman holds the output pipe open while the relay process is alive. Flush the response
    // and exit when the server sends EOF, including HTTP responses delimited by that EOF.
    stream.once("end", () => process.stdout.end(() => process.exit(0)));
  });
}
open("127.0.0.1");
`;

interface Listener {
  hostPort: number;
  containerId: string;
  requested: number | null;
  server: Server;
  clients: Set<Socket>;
}

export class PortForwards {
  private listeners = new Map<number, Listener>();
  private errors = new Map<number, string>();

  statuses(ports: PortForward[]): PortForwardStatus[] {
    return ports.map((port) => ({
      ...port,
      boundPort: this.listeners.get(port.containerPort)?.hostPort ?? null,
      error: this.errors.get(port.containerPort),
    }));
  }

  private close(port: number): void {
    const listener = this.listeners.get(port);
    if (!listener) return;
    this.listeners.delete(port);
    listener.server.close();
    for (const client of listener.clients) client.destroy();
  }

  clear(): void {
    for (const port of this.listeners.keys()) this.close(port);
    this.errors.clear();
  }

  /** Reconcile listeners after a container starts or the user edits its forwarding settings. */
  async sync(bin: string, containerId: string, ports: PortForward[], strictPort?: number): Promise<void> {
    const desired = new Map(ports.map((p) => [p.containerPort, p.hostPort]));
    for (const [port, listener] of this.listeners) {
      if (listener.containerId !== containerId || !desired.has(port) || desired.get(port) !== listener.requested) this.close(port);
    }
    for (const port of this.errors.keys()) if (!desired.has(port)) this.errors.delete(port);
    for (const port of ports) {
      if (this.listeners.has(port.containerPort)) continue;
      try {
        this.listeners.set(port.containerPort, await this.listen(bin, containerId, port));
        this.errors.delete(port.containerPort);
      } catch (error) {
        const cause = error as NodeJS.ErrnoException;
        const message =
          cause.code === "EADDRINUSE" && port.hostPort != null
            ? `Local port ${port.hostPort} is already in use.`
            : `Could not forward container port ${port.containerPort}. ${cause.message}`;
        this.errors.set(port.containerPort, message);
        if (strictPort === port.containerPort) throw new Error(message);
      }
    }
  }

  private async listen(bin: string, containerId: string, port: PortForward): Promise<Listener> {
    const clients = new Set<Socket>();
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
      if (clients.size >= 32) {
        socket.destroy();
        return;
      }
      clients.add(socket);
      const child = spawn(
        bin,
        ["exec", "-i", "--detach-keys=", containerId, "/usr/local/bin/pico-run", "/usr/local/bin/node", "-e", relay, String(port.containerPort)],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
      socket.once("close", () => {
        clients.delete(socket);
        child.kill();
      });
      socket.on("error", () => socket.destroy());
      socket.setTimeout(300_000, () => socket.destroy());
      child.on("error", () => socket.destroy());
      child.stdin.on("error", () => socket.destroy());
      child.stdout.on("error", () => socket.destroy());
      child.once("close", (code) => {
        if (code !== 0) socket.destroy();
        else socket.end();
      });
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: port.hostPort ?? 0, exclusive: true }, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (error) => {
      this.close(port.containerPort);
      this.errors.set(port.containerPort, error.message);
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Could not determine the local port.");
    }
    return { hostPort: address.port, requested: port.hostPort, containerId, server, clients };
  }
}

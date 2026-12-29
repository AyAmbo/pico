// Run a test command with its own mock provider. The kernel selects a free port.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { isIPv4 } from "node:net";
import { server } from "./server.mjs";

const [command, ...args] = process.argv.slice(2);
if (!command) throw new Error("Usage: node tools/mock-llm/with-server.mjs <command> [args...]");
const bind = process.env.MOCK_BIND || JSON.parse(execFileSync("ip", ["-j", "-4", "route", "get", "192.0.2.1"], { encoding: "utf8" }))[0]?.prefsrc;
if (!isIPv4(bind) || bind === "0.0.0.0") throw new Error("Set MOCK_BIND to a local IPv4 address on a trusted network.");
const rootless = execFileSync("podman", ["info", "--format", "{{.Host.Security.Rootless}}"], { encoding: "utf8" }).trim();
if (rootless !== "true" && rootless !== "false") throw new Error("Podman did not report its rootless status.");

server.listen(0, bind);
await once(server, "listening");
try {
  const { port } = server.address();
  const response = await fetch(`http://${bind}:${port}/v1/models`);
  if (!response.ok) throw new Error("The mock provider failed its startup check.");
  // pasta copies the host's LAN address into the guest. Route requests from
  // rootless sessions through Podman's host mapping instead.
  const host = rootless === "true" ? "host.containers.internal" : bind;
  const env = { ...process.env, MOCK_URL: `http://${host}:${port}/v1` };
  const child = spawn(command, args, { env, stdio: "inherit" });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  server.close();
}

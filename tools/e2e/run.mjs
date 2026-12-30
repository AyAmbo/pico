// The real Electron app, isolated portable installations and disposable Podman sessions.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const tests = [
  "startup",
  "setup",
  "recovery",
  "cleanup",
  "on-demand",
  "workspace-review",
  "workspace-reliability",
  "chat-links",
  "branch-restore",
  "shared-session",
  "window-recovery",
  "container-templates",
  "metrics-layout",
  "collaboration",
  "side-work",
  "long-chat",
  "thinking",
  "skills",
  "providers",
  "power",
  "wireguard",
];
if (process.argv.includes("--list")) {
  console.log(tests.join("\n"));
  process.exit(0);
}
if (!process.env.MOCK_URL) throw new Error("Set MOCK_URL or run with tools/mock-llm/with-server.mjs. See docs/BUILD.md.");
for (const test of tests) {
  execFileSync(process.execPath, [fileURLToPath(new URL(test + ".mjs", import.meta.url))], { stdio: "inherit" });
}

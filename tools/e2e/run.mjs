// The real Electron app, isolated portable installations and disposable Podman sessions.
import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tests = [
  "startup",
  "setup",
  "recovery",
  "historical-profiles",
  "cleanup",
  "input-safety",
  "on-demand",
  "session-header",
  "workspace-review",
  "workspace-reliability",
  "chat-links",
  "branch-restore",
  "shared-session",
  "compaction",
  "session-boundaries",
  "mcp",
  "mcp-credentials",
  "mcp-inventory",
  "mcp-permissions",
  "mcp-lifecycle",
  "group-editor",
  "window-recovery",
  "container-templates",
  "metrics-layout",
  "collaboration",
  "group-workspace",
  "agent-messages",
  "side-work",
  "long-chat",
  "thinking",
  "tool-stream",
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
const [arg] = process.argv.slice(2);
const image = arg ? resolve(arg) : undefined;
if (image) accessSync(image, constants.X_OK);
const scratch = mkdtempSync(join(tmpdir(), "pico-checks-"));
console.log("Testing", image ?? "development build", "with captures in", scratch);
for (const test of image ? [...tests, "appimage-smoke"] : tests) {
  console.log("Checking", test);
  execFileSync(process.execPath, [fileURLToPath(new URL(test + ".mjs", import.meta.url)), ...(image ? [image, scratch] : [])], { stdio: "inherit" });
}

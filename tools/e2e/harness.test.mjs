import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { mockLan, prepareDataDir } from "./harness.mjs";

test("test setup refuses populated portable installations", (t) => {
  const root = mkdtempSync(join(tmpdir(), "pico-harness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "pico-data");
  const opts = { mockUrl: "http://127.0.0.1:1/v1" };
  prepareDataDir(home, opts);
  const files = ["settings.json", "models.json"].map((file) => join(home, "profiles", "personal", "agent", file));
  for (const file of files) writeFileSync(file, "keep me");
  assert.throws(() => prepareDataDir(home, opts), { code: "EEXIST" });
  for (const file of files) assert.equal(readFileSync(file, "utf8"), "keep me");
});

for (const rootless of [true, false]) {
  test(`mock provider serves the host and selects the container URL for rootless=${rootless}`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pico-mock-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, "podman"), `#!/bin/sh\necho ${rootless}\n`, { mode: 0o755 });
    const url = new URL(
      execFileSync(process.execPath, ["tools/mock-llm/with-server.mjs", process.execPath, "-p", "process.env.MOCK_URL"], {
        env: { ...process.env, MOCK_BIND: "127.0.0.1", PATH: dir + ":" + process.env.PATH },
        encoding: "utf8",
        timeout: 10000,
      }).trim(),
    );
    assert.equal(url.hostname, rootless ? "host.containers.internal" : "127.0.0.1");
    assert.ok(Number(url.port) > 0);
    assert.equal(url.pathname, "/v1");
    assert.deepEqual(mockLan(url), rootless ? { network: "lan", lanSubnets: ["169.254.1.2/32"] } : { network: "lan" });
  });
}

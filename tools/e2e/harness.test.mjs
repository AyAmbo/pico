import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareDataDir } from "./harness.mjs";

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

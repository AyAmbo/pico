import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const retired = /(?:^|\/)node_modules\/(npm|promzard|init-package-json)(?:\/|$)/;
for (const lock of ["package-lock.json", "scripts/pi-seed/package-lock.json"]) {
  for (const [path, pkg] of Object.entries(read(lock).packages)) {
    assert(!retired.test(path), `Unexpected installer dependency in ${lock} at ${path}`);
    if (path.endsWith("node_modules/tar")) {
      const [major, minor, patch] = pkg.version.split(".").map(Number);
      assert(major > 8 || (major === 8 && (minor > 0 || patch >= 2)), `Review tar ${pkg.version} in ${lock}`);
    }
  }
}

if (process.argv.includes("--packaged")) {
  const { listPackage } = await import("@electron/asar");
  const base = "dist/linux-unpacked/resources";
  const resources = join(base, "resources");
  const dir = join(resources, "installer");
  assert(!existsSync(join(resources, "npm")), "The old npm installer was packaged");
  assert.deepEqual(readdirSync(dir).sort(), ["LICENSE", "THIRD-PARTY-NOTICES.md", "installer.sha256", "pnpm"]);
  const digest = createHash("sha256")
    .update(readFileSync(join(dir, "pnpm")))
    .digest("hex");
  for (const root of [resources, "resources"]) {
    assert.equal(readFileSync(join(root, "installer", "installer.sha256"), "utf8").trim(), digest + "  pnpm");
  }
  const seed = join(resources, "pi-seed", read("package.json").pico.piVersion + ".tar");
  const files = execFileSync("tar", ["-tf", seed], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\n");
  for (const file of [...files, ...listPackage(join(base, "app.asar"))]) {
    assert(!retired.test(file), `Unexpected packaged installer dependency at ${file}`);
  }
  console.log("Verified the packaged installer, pi archive and app.asar.");
}

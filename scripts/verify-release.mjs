// Build only the staged bytes. No local outputs, untracked modules or profiles
// from the maintainer checkout can accidentally satisfy a release test.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { artifact, checkedDigest, git, publishedDigest, receipt, saveEvidence, stagedSource } from "./release-evidence.mjs";

const rehearsal = process.argv[2] === "--rehearse";
assert.ok(process.argv.length === (rehearsal ? 3 : 2), "Expected no arguments or --rehearse");
const source = stagedSource();
const name = artifact(source.version);
const last = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*");
const previous = resolve("dist", artifact(last.slice(1)));
if (!rehearsal) {
  assert.ok(!git("tag", "--list", "v" + source.version), "Use --rehearse to test without replacing a tagged build.");
  rmSync(receipt, { force: true });
}
const previousHash = publishedDigest(previous);
const work = mkdtempSync(join(tmpdir(), "pico-verify-"));
const cwd = join(work, "source");
mkdirSync(cwd);
const image = join(cwd, "dist", name);
mkdirSync("test-results", { recursive: true });
const report = mkdtempSync(resolve("test-results", rehearsal ? "rehearsal-" : "candidate-"));
const run = (bin, ...args) => {
  console.log("Checking", bin, ...args);
  execFileSync(bin, args, { cwd, stdio: "inherit", env: { ...process.env, PICO_PREVIOUS_IMAGE: previous } });
};
const clean = () => {
  assert.deepEqual(stagedSource(), source, "Staged files changed during the checks");
  execFileSync("git", ["--work-tree=" + cwd, "diff", "--exit-code", source.tree, "--"], { stdio: "inherit" });
};
try {
  const snapshot = join(work, "source.tar");
  execFileSync("git", ["archive", "--format=tar", "--output=" + snapshot, source.tree]);
  run("tar", "-xf", snapshot);
  clean();
  run("npm", "ci", "--no-audit", "--no-fund");
  run("npm", "run", "check");
  run("npm", "run", "dist");
  const imageHash = checkedDigest(image);
  run("npm", "run", "test:integration");
  for (const extra of [[], [image]]) {
    run(process.execPath, "tools/mock-llm/with-server.mjs", "xvfb-run", "-a", process.execPath, "tools/e2e/run.mjs", ...extra);
  }
  run("xvfb-run", "-a", process.execPath, "tools/quality/compare.mjs", previous, image, report);
  clean();
  assert.equal(imageHash, checkedDigest(image), "Candidate changed during testing");
  assert.equal(previousHash, publishedDigest(previous), "Previous build changed during testing");
  if (rehearsal) {
    console.log("Rehearsal passed. No release authorization written.");
  } else {
    for (const suffix of ["", ".sha256"]) {
      const dest = join("dist", name + suffix);
      copyFileSync(image + suffix, dest + ".tmp");
      renameSync(dest + ".tmp", dest);
    }
    assert.equal(imageHash, checkedDigest(join("dist", name)));
    const { id, evidence } = saveEvidence(source, imageHash, previousHash, basename(report));
    console.log("Candidate", id, "for independent engineering and design review.", evidence);
  }
} finally {
  rmSync(work, { force: true, recursive: true });
}

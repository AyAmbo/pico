import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { publishedDigest } from "./release-evidence.mjs";
import { performanceChanges, screenNames, repetitions } from "../tools/quality/measurements.mjs";

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "pico release-"));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const run = () => spawnSync(process.execPath, [fileURLToPath(new URL("release.mjs", import.meta.url)), "Example"], { cwd, env, encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.name", "pico contributors");
  git("config", "user.email", "developer@example.invalid");
  git("commit", "--allow-empty", "-m", "Development only");
  for (const remote of ["origin", "preview"]) {
    const path = join(cwd, ".git", remote + ".git");
    git("init", "--bare", "-b", "main", path);
    git("remote", "add", remote, path);
    git("config", "pico.forgejo" + remote, path);
    const start = remote === "origin" ? "HEAD" : git("commit-tree", git("write-tree"), "-m", "Public history");
    git("push", remote, start + ":refs/heads/main");
  }
  function stage(version) {
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ version }));
    writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ version, packages: { "": { version } } }));
    writeFileSync(join(cwd, "CHANGELOG.md"), "## " + version + " · Example\n");
    git("add", "package.json", "package-lock.json", "CHANGELOG.md");
  }
  stage("1.0.0");
  const remoteRef = (remote, ref) => git("--git-dir=.git/" + remote + ".git", "rev-parse", ref);
  const evidence = new URL("release-evidence.mjs", import.meta.url);
  const review = (id, role, reviewer, verdict = "approve") =>
    spawnSync(process.execPath, [fileURLToPath(evidence), id, role, reviewer, verdict, "Synthetic review notes."], { cwd, env, encoding: "utf8" });
  function verify(version = "1.0.0", flag = false, change = () => {}) {
    // Simulate only the expensive build/test producer. Run the real review and publication consumers.
    const dest = "pico-" + version + "-x86_64.AppImage";
    mkdirSync(join(cwd, "dist"), { recursive: true });
    const image = join(cwd, "dist", dest);
    writeFileSync(image, "verified build", { mode: 0o755 });
    const digest = createHash("sha256").update("verified build").digest("hex");
    writeFileSync(image + ".sha256", digest + "  " + dest + "\n");
    mkdirSync(join(cwd, "test-results"), { recursive: true });
    const dir = mkdtempSync(join(cwd, "test-results", "candidate-"));
    const trial = { startupMs: 1700, historyMs: 180, switchMs: 80, returnMs: 75, workingSetMiB: 510, chatNodes: 410 };
    const series = Array(repetitions).fill(trial);
    for (const side of ["previous", "candidate", "diff"]) {
      mkdirSync(join(dir, side));
      for (const name of screenNames) writeFileSync(join(dir, side, name + ".png"), "mock capture");
    }
    const report = {
      previous: "previous",
      candidate: digest,
      samples: { previous: series, candidate: series },
      metrics: performanceChanges(series, series),
      screens: screenNames.map((name) => ({ name, width: 1280, height: 880, changed: flag ? 200 : 0, review: flag })),
    };
    change(dir, report);
    writeFileSync(join(dir, "comparison.json"), JSON.stringify(report));
    writeFileSync(join(dir, "index.html"), "Synthetic report");
    const code =
      "import {saveEvidence,stagedSource} from " + JSON.stringify(evidence.href) + "; console.log(saveEvidence(stagedSource(),...process.argv.slice(1)).id)";
    const id = execFileSync(process.execPath, ["--input-type=module", "-e", code, digest, "previous", basename(dir)], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return { id, image, dir };
  }
  function approve(version) {
    const { id } = verify(version);
    for (const role of ["engineering", "design"]) {
      const result = review(id, role, "agent-" + role);
      assert.equal(result.status, 0, result.stderr);
    }
  }
  return { cwd, git, run, stage, remoteRef, verify, review, approve, env };
}

test("successive releases publish the staged files, keep separate histories and protect existing tags", (t) => {
  const { cwd, git, run, stage, remoteRef, approve } = fixture(t);
  writeFileSync(join(cwd, "local.txt"), "untracked");
  for (const version of ["1.0.0", "1.0.1"]) {
    stage(version);
    approve(version);
    const tree = git("write-tree");
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    for (const remote of ["origin", "preview"]) {
      assert.equal(remoteRef(remote, "main^{tree}"), tree);
      assert.equal(remoteRef(remote, "v" + version + "^{}"), remoteRef(remote, "main"));
    }
    assert.equal(git("rev-parse", "publication"), remoteRef("preview", "main"));
    assert.notEqual(remoteRef("origin", "main"), remoteRef("preview", "main"));
    assert.doesNotMatch(git("log", "publication", "--format=%s"), /Development only/);
    assert.equal(git("log", "-1", "publication", "--format=%ae"), "contributors@pico.invalid");
    assert.equal(git("for-each-ref", "--format=%(taggeremail)", "refs/pico-preview/tags/v" + version), "<contributors@pico.invalid>");
    const before = git("rev-parse", "HEAD");
    assert.equal(run().status, 0);
    assert.equal(git("rev-parse", "HEAD"), before);
  }
  git("add", "local.txt");
  assert.match(run().stderr, /already exists/);
});

test("a rejected preview push can be retried without moving the development tag", (t) => {
  const { cwd, git, run, remoteRef, approve } = fixture(t);
  approve();
  const hook = join(cwd, ".git", "preview.git", "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  assert.notEqual(run().status, 0);
  const dev = remoteRef("origin", "v1.0.0");
  rmSync(hook);
  const retry = run();
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(remoteRef("origin", "v1.0.0"), dev);
  assert.equal(remoteRef("preview", "v1.0.0^{tree}"), git("write-tree"));
});

test("a changed push URL blocks both repositories before a local commit", (t) => {
  const { git, run, remoteRef } = fixture(t);
  const before = git("rev-parse", "HEAD");
  git("remote", "set-url", "--push", "preview", "different.git");
  assert.match(run().stderr, /pinned Forgejo/);
  assert.equal(remoteRef("origin", "main"), before);
  assert.equal(git("rev-parse", "HEAD"), before);
});

test("untested, rejected, stale or self-reviewed candidates cannot commit or tag", (t) => {
  const { git, run, verify, review, remoteRef } = fixture(t);
  const before = git("rev-parse", "HEAD");
  assert.match(run().stderr, /Missing test results/);
  const { id } = verify(undefined, true);
  assert.match(run().stderr, /Missing engineering review/);
  assert.equal(review(id, "engineering", "first").status, 0);
  assert.match(run().stderr, /Missing design review/);
  assert.notEqual(review(id, "design", "second").status, 0, "changed screens require acknowledgment");
  assert.equal(review(id, "design", "FIRST", "accept-changes").status, 0);
  assert.match(run().stderr, /independent reviewers/);
  assert.equal(review(id, "design", "second", "block").status, 0);
  assert.match(run().stderr, /has not cleared/);
  assert.equal(review(id, "design", "second", "accept-changes").status, 0);
  verify();
  assert.match(run().stderr, /Stale engineering/);
  assert.notEqual(review(id, "engineering", "first").status, 0);
  assert.equal(git("rev-parse", "HEAD"), before);
  assert.equal(remoteRef("origin", "main"), before);
  assert.equal(git("tag", "--list"), "");
});

test("changes to the image, its checksum, the report or staged files revoke verification", (t) => {
  const { cwd, git, run, verify } = fixture(t);
  const { image } = verify();
  writeFileSync(image, "substitution");
  assert.match(run().stderr, /checksum mismatch/);
  const newHash = createHash("sha256").update("substitution").digest("hex");
  writeFileSync(image + ".sha256", newHash + "  " + basename(image) + "\n");
  assert.match(run().stderr, /differs from tested build/);
  const { dir } = verify();
  writeFileSync(join(dir, "index.html"), "different");
  assert.match(run().stderr, /Comparison changed/);
  verify();
  writeFileSync(join(cwd, "source"), "later change");
  git("add", "source");
  assert.match(run().stderr, /differs from tested tree/);
  assert.equal(git("tag", "--list"), "");
});

test("a locally rebuilt pair cannot replace the published comparison baseline", (t) => {
  const { cwd, verify } = fixture(t);
  const { image } = verify();
  const sums = join(cwd, "dist/pico-1.0.0-SHA256SUMS");
  const good = createHash("sha256").update("verified build").digest("hex");
  writeFileSync(sums, good + "  " + basename(image) + "\n");
  assert.equal(publishedDigest(image), good);
  writeFileSync(image, "development");
  writeFileSync(image + ".sha256", createHash("sha256").update("development").digest("hex") + "  " + basename(image) + "\n");
  assert.throws(() => publishedDigest(image), /published SHA256SUMS/);
});

test("incomplete comparisons cannot establish test evidence", (t) => {
  const { verify, run } = fixture(t);
  for (const change of [
    (dir, report) => (report.metrics = []),
    (dir, report) => report.screens.pop(),
    (dir, report) => delete report.screens[0].changed,
    (dir, report) => delete report.screens[0].review,
    (dir, report) => (report.screens[0].changed = 900),
    (dir, report) => (report.candidate = "other"),
    (dir) => rmSync(join(dir, "candidate", screenNames[0] + ".png")),
  ]) {
    assert.throws(() => verify("1.0.0", false, change), /Incomplete|Compared different|ENOENT/);
    assert.match(run().stderr, /Missing test results/);
  }
});

test("failed reruns use only staged input and clear a previously approved result", (t) => {
  const { cwd, git, approve, env, run } = fixture(t);
  approve();
  git("tag", "v0.9.9");
  const previous = "pico-0.9.9-x86_64.AppImage";
  const digest = createHash("sha256").update("prior release").digest("hex");
  writeFileSync(join(cwd, "dist", previous), "prior release", { mode: 0o755 });
  for (const name of [previous + ".sha256", "pico-0.9.9-SHA256SUMS"]) writeFileSync(join(cwd, "dist", name), digest + "  " + previous + "\n");
  writeFileSync(join(cwd, "local.txt"), "unstaged");
  writeFileSync(
    join(cwd, "npm"),
    `#!/bin/sh
set -eu
test "$1" = ci
test -f package.json && test ! -f local.txt && test ! -d .git && test ! -d dist || exit 44
echo 'injected clean-install failure' >&2
exit 43
`,
    { mode: 0o755 },
  );
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "verify-release.mjs")], {
    cwd,
    env: { ...env, PATH: cwd + ":" + env.PATH },
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /injected clean-install failure/);
  assert.match(run().stderr, /Missing test results/);
  assert.equal(git("tag", "--list", "v1.0.0"), "");
});

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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
  return { cwd, git, run, stage, remoteRef };
}

test("successive releases publish the staged files, keep separate histories and protect existing tags", (t) => {
  const { cwd, git, run, stage, remoteRef } = fixture(t);
  writeFileSync(join(cwd, "local.txt"), "untracked");
  for (const version of ["1.0.0", "1.0.1"]) {
    stage(version);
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
  const { cwd, git, run, remoteRef } = fixture(t);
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

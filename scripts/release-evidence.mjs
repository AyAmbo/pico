// Local release records are a guard against mistakes, not a signing system.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { imageDigest, needsVisualReview, performanceChanges, screenNames } from "../tools/quality/measurements.mjs";

export const receipt = "test-results/release.json";
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const roles = ["engineering", "design"];
const hash = (data) => createHash("sha256").update(data).digest("hex");
export const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function artifact(version) {
  assert.match(version, /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/);
  return "pico-" + version + "-x86_64.AppImage";
}

export function checkedDigest(path) {
  const hex = imageDigest(path);
  assert.equal(readFileSync(path + ".sha256", "utf8").trimEnd(), hex + "  " + basename(path), "AppImage checksum mismatch");
  return hex;
}

// npm run dist can replace the adjacent checksum as well as the AppImage.
// The release manifest is retained independently from that build command.
export function publishedDigest(path) {
  const manifest = path.replace(/-x86_64\.AppImage$/, "-SHA256SUMS");
  const digest = checkedDigest(path);
  const rows = readFileSync(manifest, "utf8")
    .split(/\r?\n/)
    .filter((row) => row.endsWith("  " + basename(path)));
  assert.deepEqual(rows, [digest + "  " + basename(path)], "Previous build does not match the published SHA256SUMS");
  return digest;
}

function reportDigest(dir) {
  const files = ["index.html", "comparison.json"];
  for (const name of screenNames) for (const side of ["previous", "candidate", "diff"]) files.push(join(side, name + ".png"));
  const digest = createHash("sha256");
  for (const file of files) {
    const bytes = readFileSync(join(dir, file));
    assert.ok(bytes.length > 0, "Empty comparison file " + file);
    digest.update(hash(bytes));
  }
  return digest.digest("hex");
}

export function stagedSource() {
  assert.ok(!git("diff", "--name-only"), "Review unstaged tracked files before verifying.");
  const tree = git("write-tree");
  const { version } = JSON.parse(git("show", tree + ":package.json"));
  artifact(version);
  return { tree, version };
}

export function saveEvidence(source, image, previous, directory) {
  const dir = join("test-results", directory);
  const { previous: base, candidate, samples, metrics, screens } = read(join(dir, "comparison.json"));
  assert.ok(base === previous && candidate === image, "Compared different builds");
  assert.deepEqual(metrics, performanceChanges(samples.previous, samples.candidate), "Incomplete performance results");
  assert.deepEqual(
    screens.map((s) => s.name),
    screenNames,
    "Incomplete screenshot results",
  );
  for (const screen of screens) assert.equal(screen.review, needsVisualReview(screen), "Incomplete visual review flag for " + screen.name);
  const changes = {
    engineering: metrics.filter((m) => m.review).map((m) => m.metric),
    design: screens.filter((s) => s.review).map((s) => s.name),
  };
  const evidence = { ...source, image, previous, directory, changes, report: reportDigest(dir) };
  const id = hash(JSON.stringify(evidence));
  writeFileSync(receipt, JSON.stringify({ id, evidence }, null, 2) + "\n");
  return { id, evidence };
}

function verified(source) {
  const retry = "Run npm run release:verify on the staged release.";
  assert.ok(existsSync(receipt), "Missing test results. " + retry);
  const { id, evidence } = read(receipt);
  assert.equal(id, hash(JSON.stringify(evidence)), "Changed release evidence. " + retry);
  assert.ok(evidence.tree === source.tree && evidence.version === source.version, "Source differs from tested tree. " + retry);
  assert.match(evidence.directory, /^candidate-[a-zA-Z0-9]+$/);
  assert.equal(checkedDigest(join("dist", artifact(source.version))), evidence.image, "AppImage differs from tested build. " + retry);
  assert.equal(reportDigest(join("test-results", evidence.directory)), evidence.report, "Comparison changed. " + retry);
  return { id, evidence };
}

function reviewPath(role) {
  return "test-results/review-" + role + ".json";
}
function decision(evidence, role) {
  return evidence.changes[role].length ? "accept-changes" : "approve";
}
function validate(review, id, role) {
  assert.ok(review.id === id && review.role === role, "Stale " + role + " review. Check the current candidate.");
  assert.match(review.reviewer, /^[a-z0-9._@/-]{2,200}$/i, "Provide a distinct reviewer ID");
  assert.ok(review.notes?.trim(), "Include the review findings");
}

export function requireReviews(source) {
  const { id, evidence } = verified(source);
  const reviewers = new Set();
  for (const role of roles) {
    const path = reviewPath(role);
    assert.ok(existsSync(path), "Missing " + role + " review for " + id);
    const review = read(path);
    validate(review, id, role);
    assert.equal(review.verdict, decision(evidence, role), role + " review has not cleared this candidate");
    reviewers.add(review.reviewer.toLowerCase());
  }
  assert.equal(reviewers.size, 2, "Use two independent reviewers");
}

if (import.meta.main) {
  const [id, role, reviewer, verdict, ...words] = process.argv.slice(2);
  assert.ok(roles.includes(role), "Expected <candidate ID> <engineering|design> <reviewer ID> <verdict> <findings>");
  const current = verified(stagedSource());
  const record = { id, role, reviewer, verdict, notes: words.join(" ") };
  validate(record, current.id, role);
  const required = decision(current.evidence, role);
  assert.ok(verdict === "block" || verdict === required, "Expected block or " + required + ". Review " + current.evidence.changes[role].join(", "));
  writeFileSync(reviewPath(role), JSON.stringify(record, null, 2) + "\n");
  console.log("Recorded", role, verdict, "for", id);
}

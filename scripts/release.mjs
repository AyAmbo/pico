// Finalize a reviewed release. Each Forgejo push is atomic and independently retryable.
import { execFileSync } from "node:child_process";
import { requireReviews } from "./release-evidence.mjs";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

const treeOf = (ref) => git("rev-parse", ref + "^{tree}");
const file = (tree, path) => JSON.parse(git("show", tree + ":" + path));

function checkDestination(remote) {
  const pinned = git("config", "--local", "--default", "", "--get", "pico.forgejo" + remote);
  check(
    pinned && pinned === git("remote", "get-url", remote) && pinned === git("remote", "get-url", "--push", "--all", remote),
    "Check the pinned Forgejo destination for " + remote + " in docs/MAINTAINERS.md.",
  );
  return pinned;
}

function remoteState(remote, tag) {
  const refs = git("ls-remote", remote, "refs/heads/main", tag, tag + "^{}");
  const byName = new Map(refs.split("\n").map((line) => line.split("\t").reverse()));
  const tip = byName.get("refs/heads/main");
  check(tip, "Missing main branch on " + remote);
  return { tip, tagged: byName.get(tag + "^{}") ?? byName.get(tag) };
}

function push(remote, commit, tag, tagObject) {
  git("push", "--atomic", "--no-follow-tags", remote, commit + ":refs/heads/main", tagObject + ":" + tag);
  const { tip, tagged } = remoteState(remote, tag);
  check(tip === commit && tagged === commit, "Could not verify " + remote + ". Check the remote and retry.");
}

// Never copy development parents or the developer's local identity into the preview.
function publishPreview(tree, parent, tag, subject) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "pico contributors",
    GIT_COMMITTER_NAME: "pico contributors",
    GIT_AUTHOR_EMAIL: "contributors@pico.invalid",
    GIT_COMMITTER_EMAIL: "contributors@pico.invalid",
  };
  const run = (args, input) => execFileSync("git", args, { env, input, encoding: "utf8" }).trim();
  const commit = run(["commit-tree", tree, "-p", parent, "-m", subject]);
  // Create the annotated tag object without overwriting the development tag of the same name.
  const tagger = run(["var", "GIT_COMMITTER_IDENT"]);
  const object = run(["mktag"], [`object ${commit}`, "type commit", "tag " + tag.slice("refs/tags/".length), "tagger " + tagger, "", subject, ""].join("\n"));
  push("preview", commit, tag, object);
}

function release() {
  check(git("branch", "--show-current") === "main", "Run releases on main.");
  check(checkDestination("origin") !== checkDestination("preview"), "Use separate development and publication repositories.");
  check(!git("diff", "--name-only"), "Review unstaged tracked files before releasing.");
  const tree = git("write-tree");
  const { version } = file(tree, "package.json");
  const lock = file(tree, "package-lock.json");
  check(
    /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$/.test(version) && lock.version === version && lock.packages[""].version === version,
    "Check the version in package.json and package-lock.json.",
  );
  const sections = git("show", tree + ":CHANGELOG.md")
    .split("\n")
    .filter((line) => line.startsWith("## "));
  check(
    sections.some((line) => line.split(" ")[1] === version),
    "Add the new version to CHANGELOG.md.",
  );
  const name = "v" + version;
  const tag = "refs/tags/" + name;
  git("check-ref-format", tag);
  const description = process.argv.slice(2).join(" ").trim();
  const subject = "pico " + version + (description ? " — " + description : "");
  const head = git("rev-parse", "HEAD");
  const staged = tree !== treeOf(head);
  const localTag = git("tag", "--list", name);
  if (localTag) check(!staged && git("rev-parse", tag + "^{}") === head, name + " already exists. Use a new version.");
  requireReviews({ tree, version });
  const dev = remoteState("origin", tag);
  const preview = remoteState("preview", tag);
  git("merge-base", "--is-ancestor", dev.tip, head);
  git("fetch", "--no-tags", "preview", "refs/heads/main:refs/remotes/preview/main");
  check(git("rev-parse", "preview/main") === preview.tip, "Preview changed. Review it and retry.");
  if (dev.tagged) check(!staged && dev.tagged === head && dev.tip === head, "Development tag already exists at another revision.");
  if (preview.tagged)
    check(dev.tagged && preview.tagged === preview.tip && treeOf(preview.tip) === tree, "Publication tag already exists at another revision.");

  if (staged) git("commit", "-m", subject);
  const commit = git("rev-parse", "HEAD");
  check(treeOf(commit) === tree, "Commit differs from the reviewed files.");
  if (!dev.tagged) {
    if (!localTag) git("tag", "-a", name, commit, "-m", subject);
    push("origin", commit, tag, tag);
  }

  if (!preview.tagged) publishPreview(tree, preview.tip, tag, subject);
  git("fetch", "--no-tags", "preview", "refs/heads/main:refs/heads/publication", tag + ":refs/pico-preview/tags/" + name);
  check(treeOf("publication") === tree, "Preview files do not match the release.");
  console.log("Verified " + name + " on both Forgejo repositories.");
}

try {
  release();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

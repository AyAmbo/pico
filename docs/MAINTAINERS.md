# Recording a pico version

Every new version needs a commit and a verified tag in both private Forgejo repositories. `npm run dist` only produces local build artifacts. Complete each version on `main` with the release command.

1. Update the version and lockfile, the examples in the [setup guide](GETTING_STARTED.md) and [FAQ](FAQ.md), and add a dated heading such as `## 1.2.3 · 15 January 2027` to the [release history](../CHANGELOG.md). Check the gallery against the packaged app.
2. Stage only the intended files. Review `git status`, `git diff --cached`, the commits ahead of `origin/main` and the author and committer identities. Check for missing new files and private data.
3. Keep the previous tagged AppImage, its matching `.sha256` and the published `pico-<version>-SHA256SUMS` in `dist/`. Restore those files from the previous release if a development build overwrote them. Use the [test environment](BUILD.md#run-the-tests) and follow the [release checklist](RELEASE.md). Run `npm run release:verify` and complete the two reviews below.
4. Run `npm run release -- "Short description of the changes"`. It commits the verified staged files, tags the version and pushes the development branch first. The preview gets the same files on its own history with a neutral author. The command verifies both remote branches and tags. Each repository updates atomically. If one push fails, resolve the error and retry the same command with the same files, package and local records.
5. Verify the release from a fresh clone. [Prepare the downloads](RELEASE.md#prepare-the-downloads) with the verified package and test them before announcing the release. Keep published tags fixed and use a new version for corrections.

## Independent reviews

Verification exports the staged Git tree to a temporary directory, installs locked dependencies, runs project checks, builds the AppImage, runs Podman integration checks and the desktop suite on both builds, then [compares against the previous release](TESTING.md#compare-two-builds). Untracked files stay out. It writes the tested package and checksum in `dist/`, local evidence in `test-results/release.json` and a private comparison report in `test-results/candidate-*/index.html`. Keep the terminal output for review. A Forgejo runner is optional.

For a rehearsal, run `npm run release:verify -- --rehearse` on a staged tree. This also works before the version bump. It writes a separate report and leaves the release files and approvals alone.

Give two independent reviewers the same printed candidate ID, staged diff, release notes, test output, comparison folder and tested package. Have each give a decision, findings, and limits of their review.

- **Engineering** checks correctness, data preservation, permissions, upgrade behavior, coverage, dependency audits and timing or memory changes.
- **Design** checks the packaged interactions, themes, screenshots, zoom, keyboard access, clipping and layout changes. Inspect the actual captures even when no difference is flagged.

Record each decision locally. Use the actual reviewer or agent ID. A clear review uses `approve`. If the report flags changes for that role, inspect each change and use `accept-changes` with the reasons only if all are acceptable. Record outstanding problems with `block`.

```bash
npm run release:review -- "$candidate" engineering "$engineering_id" "$engineering_verdict" "$engineering_findings"
npm run release:review -- "$candidate" design "$design_id" "$design_verdict" "$design_findings"
```

The release command checks the tree, package, checksum, report and both decisions before committing or pushing. Changing those inputs or repeating verification requires fresh reviews. Resolve any blockers before release. Local records prevent accidental omissions and rely on the maintainer to report independent reviews honestly. They do not authenticate reviewer identities. Keep `test-results/` private and preserve it until both pushes have succeeded.

## Prepare a GitHub transfer

For a manual GitHub update, prepare a separate checkout with only the preview’s `main` branch and the current annotated tag. Set its `origin` to [AyAmbo/pico](https://github.com/AyAmbo/pico/) using `https://github.com/AyAmbo/pico/`. Leave both Forgejo remotes in the maintainer checkout unchanged.

Include the hidden `.git` directory and the update instructions in the transfer ZIP. Exclude credentials, local identities, reflogs and Forgejo addresses.

1. In a disposable copy of the extracted ZIP, fetch GitHub's current branch with `git fetch --no-tags origin main`. A previous release tag can miss later README edits or merge commits. Record the current GitHub branch tip and check whether the release tag already exists there.
2. Check `git merge-base --is-ancestor origin/main main`. If it fails, review `git log --left-right --oneline main...origin/main` and `git diff main...origin/main`. Preserve GitHub-only commits with a reviewed merge in the owner's transfer checkout. Keep GitHub history out of the Forgejo preview. If a change needs to be included in the release files, resolve it before tagging or prepare a new version.
3. Test the exact instructions from a fresh extraction. Verify that the prepared branch contains the GitHub tip and its files match the preview tag with `git diff --exit-code HEAD vX.Y.Z`. Rehearse the push against a disposable local copy of GitHub's current branch and tags. Confirm only the intended branch and tag change. Never force-push or move a release tag.

The owner pushes the branch and current tag from their own machine. If GitHub has advanced since testing, review the new commits before trying again.

## Configure a maintainer checkout

The command requires two existing Forgejo repositories with separate histories. Check the fetch and push addresses with `git remote -v` first. Use `origin` for private development and `preview` for the publication preview. Both use `main`. Store the verified destinations once in the checkout’s local Git configuration.

```bash
git config --local remote.preview.tagOpt --no-tags
git config --local pico.forgejoOrigin "$(git remote get-url origin)"
git config --local pico.forgejoPreview "$(git remote get-url preview)"
```

Changing the destination stops the release. Review any change before updating those settings. The preview branch is tracked locally as `publication`, with its tags under `refs/pico-preview/tags/`. Keep the two histories separate when publishing elsewhere.

Run the archive command in a fresh clone of the preview with its release tag. In a maintainer checkout the equivalent source is `refs/pico-preview/tags/v$version`. Attach the AppImage, its `.sha256` file, source archive and `SHA256SUMS` list to both releases. [Verify the downloads](GETTING_STARTED.md#check-the-downloads) from each against the local files.

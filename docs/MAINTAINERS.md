# Recording a pico version

Every new version needs a commit and a verified tag in both private Forgejo repositories. `npm run dist` only produces local build artifacts. Complete each version on `main` with the release command.

1. Update the version and lockfile, the examples in the [setup guide](GETTING_STARTED.md) and [FAQ](FAQ.md), and add a dated heading such as `## 1.2.3 · 15 January 2027` to the [release history](../CHANGELOG.md). Check the gallery against the packaged app.
2. Stage only the intended files. Review `git status`, `git diff --cached`, the commits ahead of `origin/main` and the author and committer identities. Check for missing new files and private data.
3. After testing, run `npm run release -- "Short description of the changes"`. It commits the staged files, tags the version and pushes the development branch first. The preview gets the same files on its own history with a neutral author. The command verifies both remote branches and tags. Each repository updates atomically. If one push fails, resolve the error and retry the same command with the same files.
4. Verify the release from a fresh clone. [Prepare the downloads](RELEASE.md#prepare-the-downloads) and test them before announcing the release. Keep published tags fixed and use a new version for corrections.

## Prepare a GitHub transfer

For a manual GitHub update, prepare a separate checkout with only the preview’s `main` branch and the current annotated tag. Set its `origin` to [AyAmbo/pico](https://github.com/AyAmbo/pico/) using `https://github.com/AyAmbo/pico/`. Leave both Forgejo remotes in the maintainer checkout unchanged.

Include the hidden `.git` directory and the update instructions in the transfer ZIP. Exclude credentials, local identities, reflogs and Forgejo addresses. Check the extracted copy against the preview tree and test a fast-forward from the previous release in a disposable local repository. The owner pushes the branch and current tag from their own machine.

## Configure a maintainer checkout

The command requires two existing Forgejo repositories with separate histories. Check the fetch and push addresses with `git remote -v` first. Use `origin` for private development and `preview` for the publication preview. Both use `main`. Store the verified destinations once in the checkout’s local Git configuration.

```bash
git config --local remote.preview.tagOpt --no-tags
git config --local pico.forgejoOrigin "$(git remote get-url origin)"
git config --local pico.forgejoPreview "$(git remote get-url preview)"
```

Changing the destination stops the release. Review any change before updating those settings. The preview branch is tracked locally as `publication`, with its tags under `refs/pico-preview/tags/`. Keep the two histories separate when publishing elsewhere.

Run the archive command in a fresh clone of the preview with its release tag. In a maintainer checkout the equivalent source is `refs/pico-preview/tags/v$version`. Attach the AppImage, its `.sha256` file, source archive and `SHA256SUMS` list to both releases. [Verify the downloads](GETTING_STARTED.md#check-the-downloads) from each against the local files.

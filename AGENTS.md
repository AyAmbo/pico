# Releasing pico

For every new pico version, follow [the release checklist](docs/RELEASE.md). Update the version, lockfile, examples and release history. Run the checks and review the exact files to include.

In the [maintainer checkout](docs/MAINTAINERS.md), stage the intended files and run `npm run release -- "Short description"`. Verify the commit and version tag on both configured Forgejo repositories before calling the release complete. If a push fails, resolve the issue and retry the same release. Report any remaining blocker.

Keep development history out of the publication branch. Never push all refs or move an existing release tag. Keep builds, profiles, credentials and machine-specific settings out of Git.

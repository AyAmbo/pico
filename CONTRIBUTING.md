# Contributing to pico

Bug reports, feature ideas, documentation fixes and code changes are welcome. Start with the [guides](docs/README.md) or the [map of the codebase](docs/DESIGN.md#where-to-start).

## Open an issue

Search existing issues first. If you find the same problem, add any new steps or environment details there.

- **Bug report** — Include the pico version from **Settings → About**, or the AppImage filename or source revision if startup fails, your Linux distribution, the steps to reproduce the problem and what you expected to happen. A small example using a disposable profile helps.
- **Feature request** — Describe the task you want to complete, where you get stuck and how you would like pico to help.

For security concerns, follow the [private reporting instructions](SECURITY.md#report-a-problem-privately). Public issues and pull requests are visible to everyone. Remove keys, tokens, private paths and conversation content from examples, logs and screenshots. Keep profiles and VPN files private.

## Work on a change

Fork the repository and create a branch from `main`. For documentation changes, run `git diff --check`, read the rendered pages and follow the changed links. You can skip the app build for a documentation-only change.

For code changes, follow the [build and test guide](docs/BUILD.md). Use a disposable profile and sample project. Development runs use `pico-data/` in the checkout by default. Leave that folder, local configuration and build artifacts untracked.

## Test and submit

1. Keep the change focused. For significant bugs, add a [regression test](docs/REGRESSIONS.md) and describe the result before and after the fix.
2. For code changes, run `npm run check` for types, formatting, unit tests and the build. If you change the pi bridge, include its regenerated files in `resources/bridge/`.
3. For session, networking or container changes, run the [Podman and desktop tests](docs/BUILD.md#run-the-tests). For UI changes, check both themes, a narrow window and increased zoom.
4. Open a pull request against `main`. Explain what changed, link any related issue, and list the checks you ran and anything you could not verify. Include a screenshot for visible changes when helpful.

Maintainers handle version numbers, tags and [releases](docs/RELEASE.md).

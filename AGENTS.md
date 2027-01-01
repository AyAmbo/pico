# Protect existing behavior

Before changing a feature, find its [regression checks](docs/REGRESSIONS.md). For significant bugs, reproduce the failure on the affected code, keep a focused test, and run it again after the fix. For desktop issues, use [the same scenario on both builds](docs/TESTING.md#prove-a-fix). Report an inconclusive reproduction honestly. Use synthetic data and disposable installations.

Run the relevant checks while developing. After each feature, run the interaction tests for the affected areas and update the checklist. Keep historical fixtures frozen. Include the failing observation, passing result, controls and untested environments in the handoff.

# Releasing pico

For every new pico version, follow [the release checklist](docs/RELEASE.md). Update the version, lockfile, examples and release history. Run the checks and review the exact files to include.

In the [maintainer checkout](docs/MAINTAINERS.md), stage only intended files. Run `npm run release:verify` and use the exact AppImage it tested. Start two independent review agents for each candidate, one for engineering and one for design. Give each the candidate ID, staged diff, test results and [review instructions](docs/MAINTAINERS.md#independent-reviews). Include the performance report and images. Ask for explicit findings and a decision. Record their real results with `npm run release:review`. Never approve your own work or invent reviews. Fix blockers, verify again and request fresh reviews for changed candidates.

After both reviews clear the same candidate, run `npm run release -- "Short description"`. Verify the commit and version tag on both configured Forgejo repositories before calling the release complete. If a push fails, resolve the issue and retry the same release. Report any remaining blocker.

Keep development history out of the publication branch. Never push all refs or move an existing release tag. Keep builds, profiles, credentials and machine-specific settings out of Git.

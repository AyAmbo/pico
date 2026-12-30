# Release checks

[pico home](../README.md) · [Guides](README.md) · [Build and test](BUILD.md)

Build from a clean Linux x86_64 checkout. Use a disposable test account or VM for Podman tests. Keep personal profiles, model credentials and VPN files outside the checkout.

## Source and dependencies

- Verify the source revision, version in `package.json`, lockfiles, MIT license, generated bridge and images. Confirm the pi version in `scripts/pi-seed/package.json` agrees with `pico.piVersion`.
- Run a secret scanner over both the checkout and its complete Git history. Check author metadata, remote addresses, generated files and screenshot text separately.
- Review the production, seed and build dependency trees. Audit the native installer separately using `cargo-audit` with binary scanning support.

```bash
npm ci
npm run check
git diff --exit-code -- resources/bridge
npm run seed:pi
npm run test:integration
npm run dist
cargo audit bin dist/linux-unpacked/resources/resources/installer/pnpm
npm audit --omit=dev
npm audit --prefix scripts/pi-seed
npm audit
```

CI runs on Linux pushes and pull requests. It fails on high or critical findings in any npm scope and on vulnerabilities reported for the native installer. A successful CI run still requires review of outstanding advisories and the packaged contents.

### Installer dependency review

The [installer recipe](../scripts/installer/Containerfile) builds the Linux pnpm CLI from pinned upstream source and checks both the archive and the resulting Cargo lockfile. It applies the upstream dependency update for [RUSTSEC-2026-0620](https://rustsec.org/advisories/RUSTSEC-2026-0620.html). Remove that step when upgrading to a release which already contains the fix.

The build embeds dependency metadata with `cargo-auditable`. Verify that `cargo audit bin` reads the embedded inventory. An audit of the upstream workspace includes unrelated tools and test dependencies. Review warnings and check the version and license notices in `resources/installer`. Confirm the runtime image has the same pnpm checksum as the AppImage and excludes the retired npm CLI.

`npm run check` checks both JavaScript lockfiles. `npm run dist` inspects the unpacked application, its installer digest and the pi archive before writing the checksum. When updating Electron Builder, review the scoped tar, node-gyp and minimatch overrides and remove them when upstream supports the fixed versions.

## Desktop checks

Use the [mock provider](BUILD.md#run-the-tests) on a trusted network. The tour needs an IPv4 LAN resolver. Set `MOCK_DNS` explicitly if the first system resolver is unsuitable.

```bash
node tools/mock-llm/with-server.mjs bash -e <<'CHECKS'
scratch="$(mktemp -d)"
image="dist/pico-$(node -p 'require("./package.json").version')-x86_64.AppImage"
xvfb-run -a npm run e2e
xvfb-run -a node tools/e2e/tour.mjs "$scratch" "$scratch/tour"
xvfb-run -a node tools/e2e/startup.mjs "$image"
xvfb-run -a node tools/e2e/setup.mjs "$image"
xvfb-run -a node tools/e2e/recovery.mjs "$image"
xvfb-run -a node tools/e2e/cleanup.mjs "$image"
xvfb-run -a node tools/e2e/on-demand.mjs "$image"
xvfb-run -a node tools/e2e/workspace-review.mjs "$image"
xvfb-run -a node tools/e2e/workspace-reliability.mjs "$image"
xvfb-run -a node tools/e2e/chat-links.mjs "$image"
xvfb-run -a node tools/e2e/appimage-smoke.mjs "$image" "$scratch/package"
xvfb-run -a node tools/e2e/shared-session.mjs "$image"
xvfb-run -a node tools/e2e/collaboration.mjs "$image"
xvfb-run -a node tools/e2e/side-work.mjs "$image"
xvfb-run -a node tools/e2e/long-chat.mjs "$image"
xvfb-run -a node tools/e2e/thinking.mjs "$image"
xvfb-run -a node tools/e2e/skills.mjs "$image"
xvfb-run -a node tools/e2e/container-templates.mjs "$image"
xvfb-run -a node tools/e2e/metrics-layout.mjs "$image"
xvfb-run -a node tools/e2e/providers.mjs "$image"
xvfb-run -a node tools/e2e/window-recovery.mjs "$image"
xvfb-run -a node tools/e2e/power.mjs "$image"
xvfb-run -a node tools/e2e/wireguard.mjs "$image"
(cd dist && sha256sum -c *.AppImage.sha256)
CHECKS
```

The setup test simulates a Podman outage, checks navigation during a build, verifies contrast and zoom, imports sample transcripts and retries the failed session with real Podman.

The recovery test restores a closed profile in a separate installation and imports a second copy. It checks the workspace, transcript, attachments, model settings and fresh machine approvals. It also checks failed container inventory, retry, keyboard navigation and a cancelled deletion.

The cleanup test advances the disposable app’s clock and checks both opt-ins, cancellation, automatic archiving, container removal and workspace recovery. Inspect the controls at 100%, 140% and 200% zoom.

The on-demand test checks Podman after browsing new, stopped and deleted sessions. It covers saved model and thinking choices, drafts, side chat history, Terminal, manual Stop and the optional start on open setting.

The chat links test reopens saved history after a restart. Set `PICO_PREVIOUS_IMAGE` to an earlier AppImage to create the original session with that version. Verify plain text for missing paths, file and directory navigation, screenshot zoom, deletion and revocation without starting pi.

The workspace review test checks file links, quotes, edit conflicts, text stashes and copying a session setup while pi stays stopped. Verify palette import and export, custom shortcuts and the theme gallery at 100%, 140% and 200% zoom. Check queue changes in the shared session test and pending approvals after navigation in the side work test.

The workspace reliability test checks unsaved edits across navigation, disk changes, permissions and line endings, image retry, separate quotes and visible source lines at high zoom. Check the actual contents of linked files in the chat links test. The window recovery test also checks text and image recovery when a send fails after leaving Chat.

The packaged test copies the AppImage into a separate temporary installation. Set `PICO_TEST_PI_UPDATE` to another published pi version to install it with Podman, switch back to the bundled version, reselect the download and start a session. Include a rootless run with `PICO_TEST_FUSE=1` to verify that Podman can run the packaged installer from the mounted AppImage. Set `PICO_TEST_EXTENSION=1` to install and remove a pinned registry extension in the temporary profile. The window test deliberately crashes and freezes its own renderer.

Check prompt navigation, older pages and tool expansion after returning from Terminal. Test empty-response retries, denied writes, private copies and promotion. Confirm the collaboration test can answer and cancel a side question while a parent tool runs. Check a fresh profile for absent Pico tools, revoke an active grant and verify that a group change removes access. Inspect the panel and permission controls at 100%, 140% and 200% zoom in both themes.

Open a streaming thinking block, scroll inside it and check both scroll positions across tool calls and the final reply. Import a sample ZIP with two skills. Verify the copied references, session and profile switches, editing, groups and the available pi commands.

Verify the provider editor at 100%, 140% and 200% zoom. Check redaction, external file conflicts, backup recovery, model import from a LAN-only session and an idle restart.

The power test hides the window, simulates system sleep notifications and stalls a model stream. It checks the paused and running states of the same container through Podman. Run it under a [rootless account](BUILD.md#run-the-tests) as well. On a laptop, also check display timeout, unplugging and reconnecting power during a turn, and the [desktop lid action](FAQ.md#laptop-sleep).

Run `node tools/e2e/startup.mjs "$image"` in a KDE Wayland session too. Verify that both a normal and a maximized window appear with hardware acceleration off. Check two portable copies with separate data folders. Relaunching one should reveal only its own window. Check that starting a copy with a disconnected monitor brings its window back on screen.

Test the graphics preference after relaunch and with the command-line override. Verify that DNS lookups can fail independently of the WireGuard handshake and a TCP connection. Confirm the default never contacts a backup and that opt-in failover and recovery keep the same worker. Inspect the DNS controls and report at all three zoom levels.

Test multiple WireGuard peers with separate routes, a private DNS server and overlapping LAN access. Confirm that losing a private tunnel leaves its routes unreachable. Check a setup without a default route too.

Check that a pre-template session keeps its container on upgrade. Verify a template session keeps user tools across a mount change and offers a retry for an unavailable APT mirror. Check all nine model columns in both Metrics views at normal and enlarged interface sizes. Inspect chat, terminal, grants, profiles, containers and settings in the captured images. Check small windows, zoom, light and dark themes. Only copy reviewed screenshots into `docs/screenshots`. The dashboard may contain resource measurements from the test machine.

## Candidate

- Compare the tagged or proposed commit to a fresh clone. Verify the rendered README, links and each image against the checked-out files.
- Check the AppImage, its SHA-256 file, Electron and Chromium notices and the generated third-party notices. Verify startup with a writable data directory on the target desktop.
- Keep the candidate private until release review and approval are complete. A checksum detects accidental changes but does not authenticate the publisher.

### Prepare the downloads

Once both tags are verified, create the source archive from the preview tag. Check the AppImage against the checksum generated by `npm run dist`, then make a SHA-256 list for both downloads.

```bash
(
  set -e
  version="$(node -p 'require("./package.json").version')"
  v="pico-$version"
  git -c tar.umask=0022 archive --format=tar.gz --prefix="$v/" -o "dist/$v-source.tar.gz" "refs/pico-preview/tags/v$version"
  cd dist
  sha256sum -c "$v-x86_64.AppImage.sha256"
  sha256sum "$v-x86_64.AppImage" "$v-source.tar.gz" > "$v-SHA256SUMS"
  sha256sum --check "$v-SHA256SUMS"
)
```

Attach the AppImage, its `.sha256` file, the source archive and the `SHA256SUMS` list to both releases. [Check the downloads](GETTING_STARTED.md#check-the-downloads) from each repository against the local checksums.

## Record a version

Every new version needs a commit and a verified tag in both private Forgejo repositories. `npm run dist` only produces local build artifacts. Complete each version on `main` with the release command.

1. Update the version and lockfile, the examples in the [setup guide](GETTING_STARTED.md) and [FAQ](FAQ.md), and add a dated heading such as `## 1.2.3 · 15 January 2027` to the [release history](../CHANGELOG.md). Check the gallery against the packaged app.
2. Stage only the intended files. Review `git status`, `git diff --cached`, the commits ahead of `origin/main` and the author and committer identities. Check for missing new files and private data.
3. After testing, run `npm run release -- "Short description of the changes"`. It commits the staged files, tags the version and pushes the development branch first. The preview gets the same files on its own history with a neutral author. The command verifies both remote branches and tags. Each repository updates atomically. If one push fails, resolve the error and retry the same command with the same files.
4. Verify the release from a fresh clone. [Prepare the downloads](#prepare-the-downloads) and test them before announcing the release. Keep published tags fixed and use a new version for corrections.

### Configure a maintainer checkout

The command requires two existing Forgejo repositories with separate histories. Check the fetch and push addresses with `git remote -v` first. Use `origin` for private development and `preview` for the publication preview. Both use `main`. Store the verified destinations once in the checkout’s local Git configuration.

```bash
git config --local remote.preview.tagOpt --no-tags
git config --local pico.forgejoOrigin "$(git remote get-url origin)"
git config --local pico.forgejoPreview "$(git remote get-url preview)"
```

Changing the destination stops the release. Review any change before updating those settings. The preview branch is tracked locally as `publication`, with its tags under `refs/pico-preview/tags/`. Keep the two histories separate when publishing elsewhere.

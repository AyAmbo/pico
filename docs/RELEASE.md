# Release checks

[pico home](../README.md) · [Guides](README.md) · [Build and test](BUILD.md)

Build from a clean Linux x86_64 checkout. Use a disposable test account or VM for Podman tests. Keep personal profiles, model credentials and VPN files outside the checkout.

## Source and dependencies

- Verify the source revision, version in `package.json`, lockfiles, MIT license, generated bridge and images. Confirm the pi version in `scripts/pi-seed/package.json` agrees with `pico.piVersion`.
- Run a secret scanner over both the checkout and its complete Git history. Check author metadata, remote addresses, generated files and screenshot text separately.
- Review advisories in all three scopes. Production-only npm reports exclude packages that are bundled explicitly, including the npm CLI used to install pi. Inspect its actual directory under `dist/linux-unpacked/resources/resources/npm`. Review high-severity results before distributing a build.

```bash
npm ci
npm run check
git diff --exit-code -- resources/bridge
npm run test:integration
npm run dist
npm audit --omit=dev
npm audit --prefix scripts/pi-seed
npm audit
```

CI runs on Linux pushes and pull requests. It fails on high or critical audit findings in the production dependency tree or pi seed, and critical findings in the full development tree. A successful CI run still requires review of outstanding advisories and the packaged contents.

### Installer dependency review

For 0.1.23 the production tree and the offline pi seed have no reported findings. The full audit reports 17 moderate and four high findings. The AppImage separately ships npm 12.2.3. All four high package names occur in that installer.

- [promzard](https://github.com/advisories/GHSA-fc4x-77cm-c82f) 4.0.0 is a dependency of `init-package-json` 9.0.0. That path creates new packages. Pico’s updater uses `npm install` and does not run `npm init`. The advisory lists no patched version.
- [tar](https://github.com/advisories/GHSA-jmj2-9c5q-vw73) 7.5.22 handles downloads, so its advisories matter during updates. The build toolchain also uses tar 7.5.24. npm 12 uses the version 7 stream API. A forced major-version override would change that API.
- The other two high package names, `init-package-json` and `npm`, inherit findings through dependencies. There is no newer stable npm release at the time of this review.

The [updater](../src/main/pi/updater.ts) uses a temporary Podman worker with a read-only system, no user profile, disabled install scripts, an isolated staging directory and an offline startup check. These precautions reduce exposure. They do not fix the upstream packages or cover user-enabled host tools. Keep host sessions off for untrusted projects.

Before public distribution, check for a fixed CLI, repeat all three audits, inspect packaged versions and repeat the rootless update and rollback test. Never force an npm downgrade to clear the report.

## Desktop checks

Use the [mock provider setup](BUILD.md#run-the-tests) and run these commands while it is active. The tour needs an IPv4 mock server on the local network and an IPv4 LAN resolver. Set `MOCK_DNS` explicitly if the first system resolver is unsuitable.

```bash
scratch="$(mktemp -d)"
image="dist/pico-$(node -p 'require("./package.json").version')-x86_64.AppImage"
xvfb-run -a npm run e2e
xvfb-run -a node tools/e2e/tour.mjs "$scratch" "$scratch/tour"
xvfb-run -a node tools/e2e/startup.mjs "$image"
xvfb-run -a node tools/e2e/setup.mjs "$image"
xvfb-run -a node tools/e2e/recovery.mjs "$image"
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
```

The setup test simulates a Podman outage, checks navigation during a build, verifies contrast and zoom, imports sample transcripts and retries the failed session with real Podman.

The recovery test restores a closed profile in a separate installation and imports a second copy. It checks the workspace, transcript, attachments, model settings and fresh machine approvals. It also checks failed container inventory, retry, keyboard navigation and a cancelled deletion.

The packaged test copies the AppImage into a separate temporary installation. Set `PICO_TEST_PI_UPDATE` to another published pi version to install it with Podman, switch back to the bundled version, reselect the download and start a session. Include a rootless run with `PICO_TEST_FUSE=1` to verify that Podman can read bundled npm from the mounted AppImage. The window test deliberately crashes and freezes its own renderer.

Check prompt navigation, older pages and tool expansion after returning from Terminal. Test empty-response retries, denied writes, private copies and promotion. Confirm the collaboration test can answer and cancel a side question while a parent tool runs. Check a fresh profile for absent Pico tools, revoke an active grant and verify that a group change removes access. Inspect the panel and permission controls at 100%, 140% and 200% zoom in both themes.

Open a streaming thinking block, scroll inside it and check both scroll positions across tool calls and the final reply. Import a sample ZIP with two skills. Verify the copied references, session and profile switches, editing, groups and the available pi commands.

Verify the provider editor at 100%, 140% and 200% zoom. Check redaction, external file conflicts, backup recovery, model import from a LAN-only session and an idle restart.

The power test hides the window, simulates system sleep notifications and stalls a model stream. On a laptop, also check display timeout, unplugging and reconnecting power during a turn, and the [desktop lid action](FAQ.md#laptop-sleep).

Run `node tools/e2e/startup.mjs "$image"` in a KDE Wayland session too. Verify that both a normal and a maximized window appear with hardware acceleration off. Check two portable copies with separate data folders. Relaunching one should reveal only its own window. Check that starting a copy with a disconnected monitor brings its window back on screen.

Test the graphics preference after relaunch and with the command-line override. Verify that DNS lookups can fail independently of the WireGuard handshake and a TCP connection. Confirm the default never contacts a backup and that opt-in failover and recovery keep the same worker. Inspect the DNS controls and report at all three zoom levels.

Test multiple WireGuard peers with separate routes, a private DNS server and overlapping LAN access. Confirm that losing a private tunnel leaves its routes unreachable. Check a setup without a default route too.

Check that a pre-template session keeps its container on upgrade. Verify a template session keeps user tools across a mount change and offers a retry for an unavailable APT mirror. Check all nine model columns in both Metrics views at normal and enlarged interface sizes. Inspect chat, terminal, grants, profiles, containers and settings in the captured images. Check small windows, zoom, light and dark themes. Only copy reviewed screenshots into `docs/screenshots`. The dashboard may contain resource measurements from the test machine.

## Candidate

- Compare the tagged or proposed commit to a fresh clone. Verify the rendered README, links and each image against the checked-out files.
- Check the AppImage, its SHA-256 file, Electron and Chromium notices and the generated third-party notices. Verify startup with a writable data directory on the target desktop.
- Keep the candidate private until release review and approval are complete. A checksum detects accidental changes but does not authenticate the publisher.

### Sign the downloads

Once both tags are verified, create the source archive from `publication`. Use the dedicated private signing key outside the checkout. Verify [the public identity](pico-release-signers) before signing. Keep an encrypted backup of the private key separately. Only the public identity belongs in the repository.

```bash
v="pico-$(node -p 'require("./package.json").version')"
git -c tar.umask=0022 archive --format=tar.gz --prefix="$v/" -o "dist/$v-source.tar.gz" publication
(
  cd dist
  sha256sum -c "$v-x86_64.AppImage.sha256" &&
    sha256sum "$v-x86_64.AppImage" "$v-source.tar.gz" > "$v-SHA256SUMS" &&
    ssh-keygen -Y sign -f "$PICO_RELEASE_KEY" -n pico-release "$v-SHA256SUMS" &&
    ssh-keygen -Y verify -f ../docs/pico-release-signers -I pico-release -n pico-release \
      -s "$v-SHA256SUMS.sig" < "$v-SHA256SUMS" &&
    sha256sum --check "$v-SHA256SUMS"
)
```

Attach the source archive, signed checksum list, detached signature and public signers file alongside the AppImage and its checksum. Repeat [signature and file verification](GETTING_STARTED.md#verify-a-signed-release) on fresh downloads from both repositories. Publish the fingerprint through an independent trusted channel.

## Record a version

Every new version needs a commit and a verified tag in both private Forgejo repositories. `npm run dist` only produces local build artifacts. Complete each version on `main` with the release command.

1. Update the version and lockfile, the examples in the [setup guide](GETTING_STARTED.md) and [FAQ](FAQ.md), and add a dated heading such as `## 1.2.3 · 15 January 2027` to the [release history](../CHANGELOG.md). Check the gallery against the packaged app.
2. Stage only the intended files. Review `git status`, `git diff --cached`, the commits ahead of `origin/main` and the author and committer identities. Check for missing new files and private data.
3. After testing, run `npm run release -- "Short description of the changes"`. It commits the staged files, tags the version and pushes the development branch first. The preview gets the same files on its own history with a neutral author. The command verifies both remote branches and tags. Each repository updates atomically. If one push fails, resolve the error and retry the same command with the same files.
4. Verify the release from a fresh clone. Attach the AppImage and checksum to the release for that tag and test the download before announcing it. Keep published tags fixed and use a new version for corrections.

### Configure a maintainer checkout

The command requires two existing Forgejo repositories with separate histories. Check the fetch and push addresses with `git remote -v` first. Use `origin` for private development and `preview` for the publication preview. Both use `main`. Store the verified destinations once in the checkout’s local Git configuration.

```bash
git config --local remote.preview.tagOpt --no-tags
git config --local pico.forgejoOrigin "$(git remote get-url origin)"
git config --local pico.forgejoPreview "$(git remote get-url preview)"
```

Changing the destination stops the release. Review any change before updating those settings. The preview branch is tracked locally as `publication`, with its tags under `refs/pico-preview/tags/`. Keep the two histories separate when publishing elsewhere.

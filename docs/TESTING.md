# Desktop testing

[Guides](README.md) · [Build and test](BUILD.md#run-the-tests) · [Release checks](RELEASE.md)

## Run the suite

Use a trusted network and a disposable account. Follow the [build guide](BUILD.md#run-the-tests) to prepare the pi seed, test image cache and Podman integration tests. Keep the same shell for these checks. The local mock provider accepts unauthenticated requests. The tour needs an IPv4 LAN resolver. Set `MOCK_DNS` explicitly if the first system resolver is unsuitable.

Use `npm run e2e -- --list` to see the cases. The same runner accepts an AppImage and adds one packaged smoke test. Run `npm run dist` before testing the package.

```bash
node tools/mock-llm/with-server.mjs bash -e <<'CHECKS'
image="dist/pico-$(node -p 'require("./package.json").version')-x86_64.AppImage"
test -x "$image"
xvfb-run -a npm run e2e
xvfb-run -a npm run e2e -- "$image"
scratch="$(mktemp -d)"
echo "Tour captures in $scratch/tour"
xvfb-run -a node tools/e2e/tour.mjs "$scratch" "$scratch/tour" "$image"
CHECKS
```

## Capture screenshots

The runner prints its scratch directory. To keep review images in a specific empty directory, export these variables before starting the suite.

```bash
shots="$(mktemp -d)"
echo "Review captures in $shots"
export PICO_REVIEW_DIR="$shots" PICO_CLEANUP_SHOTS="$shots"
export PICO_DNS_SHOTS="$shots" PICO_METRIC_SHOTS="$shots"
export PICO_POWER_SHOTS="$shots" PICO_PROVIDER_SHOTS="$shots" PICO_TEMPLATE_SHOTS="$shots"
```

## What to verify

The input safety test checks text composition, slash completion, a delayed file read and a memory limit typed digit by digit. It verifies the applied limit, container identity and a marker in the writable layer.

The setup test simulates a Podman outage, checks navigation during a build, verifies contrast and zoom, imports sample transcripts and retries the failed session with real Podman.

The recovery test restores a closed profile in a separate installation and imports a second copy. It checks the workspace, transcript, attachments, model settings and fresh machine approvals. It also checks failed container inventory, retry, keyboard navigation and a cancelled deletion.

The cleanup test advances the disposable app’s clock and checks both opt-ins, cancellation, automatic archiving, container removal and workspace recovery. Inspect the controls at 100%, 140% and 200% zoom.

The on-demand test checks Podman after browsing new, stopped and deleted sessions. It covers saved model and thinking choices, drafts, side chat history, Terminal, manual Stop and the optional start on open setting.

The session boundaries test checks the actual worker files and approved models, including a model change and a login-only profile. It compares system instructions with the preview, the last run and the saved transcript. It also checks delegation to temporary and existing workers, interruption and archiving while the source stays stopped.

The chat links test reopens saved history after a restart. Set `PICO_PREVIOUS_IMAGE` to an earlier AppImage to create the original session with that version. Verify plain text for missing paths, file and directory navigation, screenshot zoom, deletion and revocation without starting pi.

The workspace review test checks file links, quotes, edit conflicts, text stashes and copying a session setup while pi stays stopped. Verify palette import and export, custom shortcuts and the theme gallery at 100%, 140% and 200% zoom. Check queue changes in the shared session test and pending approvals after navigation in the side work test.

The workspace reliability test checks unsaved edits across navigation, disk changes, permissions and line endings, image retry, separate quotes and visible source lines at high zoom. Check the actual contents of linked files in the chat links test. The window recovery test also checks text and image recovery when a send fails after leaving Chat.

The agent messages test holds a real tool open in one session while another uses `pico_send`. It checks the order of agent and user steering, follow-ups, sender attribution, queue controls, manual interruption, a deferred restart, and one-time approval after adding a folder. To check sender idle shutdown manually, set the sender’s idle stop to one minute, keep the receiver busy longer than a minute and verify a single delivery with the sender still stopped.

The tool stream test checks the name, path and changing Python preview before the file exists. It checks collapsing and reopening the preview, compares the completed call with the file, then interrupts an edit and verifies the file stayed intact.

The packaged test copies the AppImage into a separate temporary installation. Set `PICO_TEST_PI_UPDATE` to another published pi version to install it with Podman, switch back to the bundled version, reselect the download and start a session. Include a rootless run with `PICO_TEST_FUSE=1` to verify that Podman can run the packaged installer from the mounted AppImage. Set `PICO_TEST_EXTENSION=1` to install and remove a pinned registry extension in the temporary profile. The window test deliberately crashes and freezes its own renderer.

Check prompt navigation, older pages and tool expansion after returning from Terminal. Test empty-response retries, denied writes, private copies and promotion. Confirm the collaboration test can answer and cancel a side question while a parent tool runs. Check a fresh profile for absent Pico tools, revoke an active grant and verify that a group change removes access. Inspect the panel and permission controls at 100%, 140% and 200% zoom in both themes.

Open a streaming thinking block, scroll inside it and check both scroll positions across tool calls and the final reply. Import a sample ZIP with two skills. Verify the copied references, session and profile switches, editing, groups and the available pi commands. Move both ungrouped skills into a new subgroup. Check that dragging a selection or a group preserves overrides. Test filtered bulk actions, undo, removal and disabled recovery. Reimport a selection from an exported ZIP and check the nested groups and supporting files. The desktop test in `tools/e2e/skills.mjs` covers these flows.

Verify the provider editor at 100%, 140% and 200% zoom. Check redaction, external file conflicts, backup recovery, model import from a LAN-only session and an idle restart.

The power test hides the window, simulates system sleep notifications and stalls a model stream. It checks the paused and running states of the same container through Podman. Run it under a [rootless account](BUILD.md#run-the-tests) as well. On a laptop, also check display timeout, unplugging and reconnecting power during a turn, and the [desktop lid action](FAQ.md#laptop-sleep).

In a KDE Wayland session, run this from the checkout in a new shell. Check the executable explicitly so a missing path cannot select the development build.

```bash
(
  set -e
  image="dist/pico-$(node -p 'require("./package.json").version')-x86_64.AppImage"
  test -x "$image"
  node tools/e2e/startup.mjs "$image"
)
```

Verify that both a normal and a maximized window appear with hardware acceleration off. Check two portable copies with separate data folders. Relaunching one should reveal only its own window. Check that starting a copy with a disconnected monitor brings its window back on screen.

Test the graphics preference after relaunch and with the command-line override. Verify that DNS lookups can fail independently of the WireGuard handshake and a TCP connection. Confirm the default never contacts a backup and that opt-in failover and recovery keep the same worker. Inspect the DNS controls and report at all three zoom levels.

Test multiple WireGuard peers with separate routes, a private DNS server and overlapping LAN access. Confirm that losing a private tunnel leaves its routes unreachable. Check a setup without a default route too.

Check that a pre-template session keeps its container on upgrade. Verify a template session keeps user tools across a mount change and offers a retry for an unavailable APT mirror. Check all nine model columns in both Metrics views at normal and enlarged interface sizes. Inspect chat, terminal, grants, profiles, containers and settings in the captured images. Check small windows, zoom, light and dark themes. Only copy reviewed screenshots into `docs/screenshots`. The dashboard may contain resource measurements from the test machine.

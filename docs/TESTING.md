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

## Prove a fix

Find the affected case in [the regression checklist](REGRESSIONS.md). With the test environment above and two trusted executable AppImages, run the same assertion against each. These examples cover live thinking, folding after a summary and MCP tools surviving a restart.

```bash
npm run prove -- thinking compact-live "$previous" "$candidate"
npm run prove -- historical-profiles summary-fold-upgrade "$previous" "$candidate"
npm run prove -- mcp mcp-restart "$previous" "$candidate"
npm run prove -- mcp-lifecycle mcp-switches "$previous" "$candidate"
npm run prove -- agent-messages queued-mcp-review "$previous" "$candidate"
npm run prove -- group-editor group-drafts "$previous" "$candidate"
npm run prove -- metrics-layout metrics-dense "$previous" "$candidate"
```

A proof succeeds only when the named assertion fails on the previous build and the whole candidate scenario passes. Exit 1 means the comparison did not demonstrate the fix. Exit 2 means the scenario could not establish a result, for example because setup failed or the assertion was never reached. Keep normal tests running on every future version. A historical proof only needs to run when investigating the bug.

The [MCP lifecycle test](../tools/e2e/mcp-lifecycle.mjs) also reports `mcp-during-start`, `inactive-mcp`, `mcp-literals` and `mcp-reconnect`. It checks actual connections and requests in disposable containers. Missing the window for a change during startup makes the result inconclusive. The [group editor test](../tools/e2e/group-editor.mjs) checks `group-links` in a group with no sessions and `group-drafts` during access changes, including a conflicting disk edit.

### Replay and compatibility data

The [mock provider](../tools/mock-llm/replay.mjs) replays [synthetic conversations](../tools/fixtures/conversations.json) over the normal streaming API. Tool calls run in the test session. Order, call IDs and expected results determine the next response. The thinking and compaction suites exercise live tools, errors, retries and recovery without paying for inference. Run a single suite with the command in the [build guide](BUILD.md#run-the-tests).

The [historical profiles](../tools/fixtures/versions) preserve the application, session and profile file formats sampled from 0.1.26 and 0.1.34. Their dates, IDs, settings, inert extension, skill and transcripts are synthetic. Each test upgrades a fresh copy and reopens it after restart. Add another directory for future migrations, keeping earlier samples unchanged. Use only hand-written or thoroughly sanitized examples. Exclude real conversations, credentials, approvals, host paths and network profiles.

## Compare two builds

On an otherwise idle machine, run `npm run compare -- "$previous" "$candidate"`. It launches both AppImages in alternating order on the same virtual display. Open the reported local `index.html` for screenshots and medians or `comparison.json` for every sample. Comparing one build against itself helps identify noise.

Each of three trials per build starts a fresh installation and opens a 300-prompt chat. Startup ends when the session list is painted. The other timings measure opening the long history, switching to an empty session and returning. Memory sums Electron process working sets in MiB, which may count shared pages more than once. The last measurement counts elements in the mounted chat.

Flag a median increase over 25% when it also exceeds 300 ms for startup, 60 ms for first history render, 50 ms for either switch, 64 MiB for memory or 100 chat elements. These are initial review thresholds. Rerun a noisy comparison before drawing conclusions.

Each build contributes 16 captures. Chat, Metrics, the top of Sessions settings and the section below Keep awake are captured in both themes across four window and zoom combinations from 100% to 200%. Where available, the lower view includes expanded compaction controls. Pink pixels mark channels that changed by more than 16 out of 255. Changes affecting at least 0.01% of a capture, with a minimum of 60 pixels, need explicit design review. Missing evidence and mismatched dimensions fail the run. A flagged difference can be intentional.

### Larger profiles

Run the [workload comparison](../tools/quality/workload.mjs) with the same Podman setup, on an otherwise idle machine.

```bash
results="$(mktemp -d)"
xvfb-run -a node tools/quality/workload.mjs "$previous" "$candidate" "$results/workload.json"
```

This uses 25 stopped sessions, a 300-prompt chat and 40,000 metric records. It measures the first launch, reopening the app, changing models, navigating the chat, browsing 100 files and switching charts. The chart test records the longest animation frame gap until the model table appears and the combined working set of the Electron processes. A separate disposable session measures starting, restarting and stopping pi, switching to Terminal and back, and importing two disabled MCP definitions. The driver launch time comes from the session log. The window show time starts inside Electron, excluding the AppImage launcher. Check that the import triggers zero extra starts. Each timing includes two animation frames after the action. Compare the three alternating samples per build. Real inference, network requests and image downloads are outside these timings.

### Launch, large histories and software rendering

Use the same two absolute AppImage paths for every comparison. The [launch test](../tools/quality/launch.mjs) opens the AppImage directly and records the first visible window and the interface-ready log event. Its launcher estimate subtracts Electron uptime from wall time. It uses a fresh, idle installation and closes only its own process after each sample. The [history test](../tools/quality/history.mjs) generates 2,400 prompts with 400 screenshots. It jumps to an earlier turn, decodes its image, switches sessions, verifies the open thought and jumps back to the end. Neither test sends an inference request.

```bash
results="$(mktemp -d)"
for software in 0 1; do
  for suite in launch history workload terminal; do
    PICO_BENCH_SOFTWARE="$software" xvfb-run -a node "tools/quality/$suite.mjs" \
      "$previous" "$candidate" "$results/$suite-$software.json"
  done
done
```

The [terminal test](../tools/quality/terminal.mjs) waits briefly after starting pi, then switches to Terminal and back four times. Compare the first visit and later visits separately. The workload test also switches immediately after startup. Testing only the immediate switch can miss a delayed first render. Both tests verify that pi stays running through the switches.

The software run passes `--disable-gpu`. History and workload check the application override and Electron feature status. Inspect the recorded `graphics` fields before attributing a difference to hardware. Xvfb can use software for both runs. Repeat on a physical desktop without `xvfb-run -a` for hardware measurements. Profile Metrics also reports time to reopen, the duration of a repeated request without painting and the number of raw records copied to the renderer. The latter should be zero. Session startup timings separate planning, starting the worker, software setup, model and MCP services, and pi initialization.

## Capture screenshots

The runner prints its scratch directory. To keep review images in a specific empty directory, export these variables before starting the suite.

```bash
shots="$(mktemp -d)"
echo "Review captures in $shots"
export PICO_REVIEW_DIR="$shots" PICO_CLEANUP_SHOTS="$shots"
export PICO_DNS_SHOTS="$shots" PICO_METRIC_SHOTS="$shots"
export PICO_POWER_SHOTS="$shots" PICO_PROVIDER_SHOTS="$shots" PICO_TEMPLATE_SHOTS="$shots"
export PICO_COMPACTION_SHOTS="$shots/compaction"
mkdir -p "$PICO_COMPACTION_SHOTS"
```

## What to verify

The input safety test checks text composition, slash completion, a delayed file read and a memory limit typed digit by digit. It verifies the applied limit, container identity and a marker in the writable layer.

The setup test simulates a Podman outage, checks navigation during a build, verifies contrast and zoom, imports sample transcripts and retries the failed session with real Podman.

The recovery test restores a closed profile in a separate installation and imports a second copy. It checks the workspace, transcript, attachments, model settings and fresh machine approvals. It also checks failed container inventory, retry, keyboard navigation and a cancelled deletion.

The cleanup test advances the disposable app’s clock and checks both opt-ins, cancellation, automatic archiving, container removal and workspace recovery. Inspect the controls at 100%, 140% and 200% zoom.

The on-demand test checks Podman after browsing new, stopped and deleted sessions. It covers saved model and thinking choices, drafts, side chat history, Terminal, manual Stop and the optional start on open setting.

The [session header test](../tools/e2e/session-header.mjs) measures the visible model name at 100%, 150% and 200% zoom. It also checks the thinking badge, sidebar layouts and switching to a very long model name. Run `npm run prove -- session-header model-name-zoom "$previous" "$candidate"` to reproduce the 150% clipping issue.

The session boundaries test checks the actual worker files and approved models, including a model change and a login-only profile. It compares system instructions with the preview, the last run and the saved transcript. It also checks delegation to temporary and existing workers, interruption and archiving while the source stays stopped.

The chat links test reopens saved history after a restart. Set `PICO_PREVIOUS_IMAGE` to an earlier AppImage to create the original session with that version. Verify plain text for missing paths, file and directory navigation, screenshot zoom, deletion and revocation without starting pi.

The workspace review test checks file links, quotes, edit conflicts, text stashes and copying a session setup while pi stays stopped. Verify palette import and export, custom shortcuts and the theme gallery at 100%, 140% and 200% zoom. Check queue changes in the shared session test and pending approvals after navigation in the side work test.

The workspace reliability test checks unsaved edits across navigation, disk changes, permissions and line endings, image retry, separate quotes and visible source lines at high zoom. Check the actual contents of linked files in the chat links test. The window recovery test also checks text and image recovery when a send fails after leaving Chat.

The [group workspace test](../tools/e2e/group-workspace.mjs) opens an empty group, sets member permissions, checks read-only behavior through both pi tools and Bash, and verifies that a new mount waits for a running command. It also checks that leaving the group removes access and ungrouping keeps the files.

The agent messages test holds a real tool open in one session while another uses `pico_send`. It checks the order of agent and user steering, follow-ups, sender attribution, queue controls, manual interruption, a deferred restart, and one-time approval after adding a folder. To check sender idle shutdown manually, set the sender’s idle stop to one minute, keep the receiver busy longer than a minute and verify a single delivery with the sender still stopped.

The tool stream test checks the name, path and changing Python preview before the file exists. It checks collapsing and reopening the preview, compares the completed call with the file, then interrupts an edit and verifies the file stayed intact.

The long chat test switches views in a 300-prompt conversation and checks that the reader stays on the same turn. The thinking test checks live folding with open and closed thoughts. The compaction and agent messages tests check that resumed work and follow-ups keep separate folds and visible answers.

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

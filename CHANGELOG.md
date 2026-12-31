# Release history

[pico home](README.md) · [Guides](docs/README.md) · [Screenshots](docs/GALLERY.md)

## 0.1.34 · 31 December 2026

### Skill library

- Select existing skills in **Settings → Skills** and choose **New group**. Enter a path such as `Development/Workflows` to create nested groups. Drag skills, selections or whole groups to reorganize them without changing session choices.
- Search, filter by enabled state, move, enable, disable or export a selection. ZIPs preserve group paths, instructions and supporting files. Review each import and choose whether to enable it.
- Undo the last change or recover copies from **Removed**. Restored skills start disabled. See [the skill library guide](docs/PERMISSIONS.md#import-and-manage-skills).

### Chat and collaboration

- Watch a [live tool preview](docs/SESSIONS.md) while pi prepares a command, file write or edit. Collapse the preview and reopen it during generation. Chat keeps your place more reliably when the window size or zoom changes.
- Send a [follow-up or a steer](docs/COLLABORATION.md#messaging) to another agent. Agent steering needs a separate permission and starts off. Review incoming messages, change their timing, postpone, resume or cancel them.
- Queued messages survive automatic restarts and idle stops while the profile stays open. Pico rechecks permissions before delivery. Manual stops, interruptions, profile changes and quitting still cancel pending messages.

### Links and maintenance

- Check the destination before opening web links from chat, the terminal, extensions, sign-in or forwarded ports. Copy the address or cancel from the same dialog.
- Linux checks run once for a push of `main` and its release tag.

### Upgrading

Finish active work and [back up your data](docs/GETTING_STARTED.md) before upgrading. Existing skill settings carry over automatically. Saving library changes upgrades the skill index. Older pico versions cannot read the new index, so keep the backup if you plan to roll back. Restart pi when idle to apply changes to active skills. Reorganizing groups alone needs no restart.

## 0.1.33 · 30 December 2026

### Session boundaries and model access

- Container sessions get a filtered set of extensions, dependencies, skills and prompt templates. Switching a package off also suspends its bundled skills and templates.
- A separate service handles profile credentials and model requests on the session’s network. New sessions allow the current model only. Approve additional models in **Permissions → Pi → Model access**.
- Foreground and detached `pi-subagents` workers can use approved models. Pico supplies the installed pi location automatically.

### Instructions and collaboration

- Open **⋯ → System instructions** in chat or terminal. Edit profile defaults or session overrides, preview the assembled prompt and inspect the last run. Agent awareness can stay off. The old 3,000-character limit is gone.
- Use **⋯ → Delegate task & reports** to send work to another session or a temporary worker. Choose the model, reasoning level and project access for new workers. Review results before sharing them with the main conversation.

### Upgrading

Back up `pico-data` and finish running jobs first. Changed mounts can recreate a worker on its next start. Keep important files in the workspace or linked folders, and record software you need in a template. A session configured with a second side-chat or subagent model needs permission for that model. An older inactive instruction stays paused.

These filesystem protections apply to container sessions. Host sessions and folders you share explicitly can still expose private files. A previously copied file remains wherever it was saved. See [Permissions](docs/PERMISSIONS.md) and [Sessions](docs/SESSIONS.md#system-instructions).

## 0.1.32 · 30 December 2026

**Protect work across session changes.** Apply complete CPU and memory limits and review container replacements before proceeding. Automatic cleanup checks unsent work across profiles and skips sessions with uncertain activity dates.

- Stop cancels pending startup work. Automatic restarts wait for Terminal input. Queued and side messages have clearer delivery and cancellation behavior.
- Keep drafts through navigation, recover unsent text after a renderer restart and save an edited file separately when the disk version changes. Chat waits for attachments before sending.
- Improve keyboard navigation, contrast, notifications, file links, model selection and large-history search. Metrics include the complete log and distinguish missing cost data from zero.
- Check pi’s session APIs before activating updates. Recheck imported extensions, restricted network startup and container helper status.
- See [container guidance](docs/CONTAINERS.md), [the first model setup](docs/PROVIDERS.md) and [desktop testing](docs/TESTING.md).

## 0.1.31 · 30 December 2026

**[Container pause and resume](docs/FAQ.md#why-couldnt-pico-pause-my-container).** Pico now explains missing container control groups and reports Podman errors when a pause or resume fails. It keeps the previous session state if the operation fails.

- Linux checks start a systemd user manager for rootless Podman and verify a real pause and resume before the installer build.
- The desktop test checks that Podman pauses and resumes the same container during a simulated laptop wake.

## 0.1.30 · 30 December 2026

**[Keep your work when switching views](docs/WORKSPACE.md).** Return to unsaved file edits from **Files → Unsaved** while the window stays open. If a send fails after you leave Chat, your text and images return to that session alongside any new draft.

- Markdown links open relative to their document. Reported edits open the exact filename, including literal percent signs. Wildcards keep their stars in chat.
- Saving preserves file permissions and mixed line endings. Refresh, image retry and the Git summary reflect current files. Deleted previews close.
- Read cited lines at 200% zoom, remove quoted excerpts separately and see when the 10-image limit skips attachments.
- Search the entire text of an earlier prompt, including words beyond the preview.

## 0.1.29 · 30 December 2026

**[File links in saved chats](docs/WORKSPACE.md#follow-a-file-link).** Pico checks which paths exist and are accessible before making them clickable. Patterns such as `car-*.png`, expressions and missing files stay readable as text.

- Open `/workspace`, subfolders and shared folders directly in **Files**. Text links still open at the cited line.
- Preview a screenshot from a file link, then click to zoom and pan. Escape returns to the preview.
- If a file disappears or access changes after the link appears, pico explains what happened without showing a machine-specific error.

## 0.1.28 · 30 December 2026

**[Review work from chat](docs/WORKSPACE.md) and [customize pico](docs/WORKSPACE.md#appearance-and-commands).** Open a file at a cited line, quote an excerpt into a draft or inspect reported edits while pi stays stopped. Search commands with **Ctrl+Shift+P**.

- Mix light and dark themes, follow the desktop, import or create palettes and choose fonts, motion and shortcuts.
- Search files, preview Markdown, edit writable text with a check for newer changes and inspect tracked Git differences.
- Filter sessions by activity, move or archive several at once and reuse a setup with separate confirmation for shared folders.
- Review attachments, stash text, check large pastes and edit individual queued messages. Side requests keep running when switching sessions.
- Check session access, active MCP tools, message delivery and change outcomes. Compare provider usage with unknown prices labeled separately.

## 0.1.27 · 30 December 2026

**[Start pi on demand](docs/SESSIONS.md#starting-a-session).** Opening a chat now leaves a stopped or deleted container alone. Read history, browse files, adjust permissions, choose a model and thinking level or write a draft before starting pi.

- Send a message or side question, run a command, choose **Terminal** or press **Start** to begin. The header shows the container’s state.
- Browsing no longer restarts either [cleanup timer](docs/CONTAINERS.md#automatic-cleanup). Open sessions, drafts, pins and ongoing work stay protected.
- To keep the previous behavior, choose **Settings → Sessions → Start pi → When opening a session**.

## 0.1.26 · 29 December 2026

**Linux beta and contributor setup.** The README now identifies the tested Linux environment. The [contributing guide](CONTRIBUTING.md) and GitHub issue forms help people report bugs, suggest features and test changes.

Local desktop tests and GitHub Actions now share a mock model launcher. Rootless Podman sessions reach the test server through `host.containers.internal`. This change affects the test setup only.

## 0.1.25 · 29 December 2026

**Optional [automatic cleanup](docs/CONTAINERS.md#automatic-cleanup).** Choose either rule in **Settings → Sessions**. Both start off and apply only while the selected profile is active.

- Archive inactive sessions after 42 hours or choose another interval. Pin a session to protect it from both rules.
- Delete stopped containers after 14 days by default. Pico keeps the conversation, workspace and persistent tools. Files and programs stored only inside the container are lost.
- Pico skips open sessions, drafts and ongoing work. Enabling deletion or shortening the interval requires confirmation.

## 0.1.24 · 29 December 2026

**A smaller installer dependency tree.** Pico uses a pinned native pnpm build for pi updates and default extension installs. The AppImage still includes pi 1.11.0 for offline startup. Switching back to an installed version works offline too.

- Update and extension containers run with two CPUs and 1 GiB of memory. Pico checks a new pi installation offline before switching.
- Keep using `npm:` sources, Git repositories and local extension folders. The default installer skips lifecycle scripts. Install extensions that ship ready to run.
- New session images include Node.js and pnpm. Existing tools in a template session’s home stay on the command path. For a project requiring `npm ci` or `npx`, add `npm` to the template’s **npm packages**. See [container templates](docs/CONTAINERS.md#keep-tools-across-container-changes).
- Builds check both lockfiles and packaged contents. CI audits the compiled installer separately from JavaScript dependencies.

## Earlier versions

Dates refer to the original builds. Several versions shipped on the same day.

| Version | Date | What changed |
| --- | --- | --- |
| **0.1.23** | 29 Dec 2026 | Kept Stop final, protected running work, improved approvals and keyboard navigation, and added [backup and recovery instructions](docs/GETTING_STARTED.md#back-up-and-restore) and SHA-256 checksums. |
| **0.1.22** | 28 Dec 2026 | [First launch](docs/GETTING_STARTED.md) guides setup. Podman retry, build progress, profile and transcript imports, status contrast and zoom navigation improved. |
| **0.1.21** | 28 Dec 2026 | [Restore software-rendered windows on KDE Wayland](docs/FAQ.md#window-recovery), recover windows from disconnected monitors and speed up first launch. |
| **0.1.20** | 28 Dec 2026 | [Import, edit and group skills](docs/PERMISSIONS.md#import-and-manage-skills), [connect multiple WireGuard networks](docs/NETWORKING.md#connect-multiple-wireguard-networks) and [keep thinking blocks open](docs/SESSIONS.md#reading-long-conversations) during a turn. |
| **0.1.19** | 27 Dec 2026 | [WireGuard connection tests](docs/NETWORKING.md#test-a-wireguard-connection), DNS overrides and optional failover. Added a [hardware acceleration switch](docs/FAQ.md#can-i-save-gpu-memory-for-a-local-model). |
| **0.1.18** | 26 Dec 2026 | [Fold long chats and jump between prompts](docs/SESSIONS.md#reading-long-conversations), track elapsed time, keep new-session model choices, retry images and use [side chat](docs/SESSIONS.md#side-chat) for diagnostics, questions or independent work. |
| **0.1.17** | 26 Dec 2026 | [Keep active turns awake](docs/FAQ.md#laptop-sleep) on external power or battery and check stalled sessions after sleep. |
| **0.1.16** | 25 Dec 2026 | [Provider and model editor](docs/PROVIDERS.md) with model import, bulk edits, backups and restart controls. Fixed branch controls after editing a prompt. |
| **0.1.15** | 25 Dec 2026 | Added [side chats](docs/SESSIONS.md#side-chat), diagnostics, [session groups and Pico permissions](docs/COLLABORATION.md), optional messaging limits and temporary container keep-awake controls. |
| **0.1.14** | 25 Dec 2026 | [Container templates](docs/CONTAINERS.md) added Python, image tools and custom package lists. Template sessions keep user tools and can restore selected APT packages. Model metrics adapt to narrow windows. |
| **0.1.13** | 24 Dec 2026 | [Chat and Terminal](docs/SESSIONS.md#chat-and-terminal) share one live pi session. Switch mid-turn with **Ctrl+J** and keep separate drafts. |
| **0.1.12** | 24 Dec 2026 | [Pi updates](docs/GETTING_STARTED.md#updates) run in a temporary Podman container and pass an offline check before activation. |
| **0.1.11** | 24 Dec 2026 | Added a locked pi installation, automated release checks and stricter handling of attachments. Updated dependencies and desktop launch safeguards. |
| **0.1.10** | 24 Dec 2026 | [Window recovery](docs/FAQ.md#window-recovery) keeps agents running. Screenshots load on demand and drafts survive a window restart. |
| **0.1.9** | 24 Dec 2026 | Improved [branch recovery](docs/FAQ.md#session-recovery) after extension commands and added a way to reopen the latest saved branch. |
| **0.1.8** | 19 Dec 2026 | Agents can [install Debian packages](docs/CONTAINERS.md#install-software-inside-a-session) while a separate network helper enforces connection rules. |
| **0.1.7** | 19 Dec 2026 | [WireGuard exceptions](docs/NETWORKING.md#use-a-local-model-with-wireguard) let sessions reach model servers on the host or LAN. |
| **0.1.6** | 10 Dec 2026 | The [container overview](docs/CONTAINERS.md#manage-containers-across-profiles) shows resource use, traffic and ports across profiles. Stop or delete containers from one place. |
| **0.1.5** | 7 Dec 2026 | Install [local extensions](docs/PERMISSIONS.md#extensions) from a folder. |
| **0.1.4** | 7 Dec 2026 | [Forward ports](docs/NETWORKING.md#preview-a-container-website) to preview a website running inside a container. |
| **0.1.3** | 4 Dec 2026 | Enabled package skills and subagent output files became readable under the session’s tool permissions. |
| **0.1.2** | 4 Dec 2026 | Fixed discovery of the bundled npm executable for in-app pi updates. |
| **0.1.1** | 2 Dec 2026 | Added image zoom and pan, original uploads for tools, live context updates, conversation trimming, expanded metrics and WireGuard support. |
| **0.1.0** | 23 Nov 2026 | First Linux AppImage with Markdown chat, pi’s terminal, portable profiles, Podman workspaces, permission controls and per-answer metrics. |

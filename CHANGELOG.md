# Release history

[pico home](README.md) · [Guides](docs/README.md) · [Screenshots](docs/GALLERY.md)

## 0.1.23 · 29 December 2026

**Stop takes priority.** A pending restart yields when you stop a session, switch profiles or quit pico. Idle restarts wait for turns, shell commands, side chats, approvals and idle holds. Revoking access can still interrupt work.

- [Unknown and Retry](docs/FAQ.md#why-is-the-container-status-unknown) identify containers that pico could not confirm stopped. A retry leaves other active sessions alone.
- Tool requests focus **Details**. Confirmation dialogs focus **Cancel**. Keyboard navigation stays in the open dialog and skips hidden controls. Errors appear inside the active dialog.
- Session menus support arrow keys. Opening a menu leaves the session stopped. Large text leaves room for the tool request, and code is easier to read in the light theme.
- Added [SHA-256 checksums for the AppImage and source archive](docs/GETTING_STARTED.md#check-the-downloads), a [profile recovery guide](docs/GETTING_STARTED.md#back-up-and-restore) and [FUSE troubleshooting](docs/FAQ.md#the-appimage-reports-a-fuse-error).

The bundled npm installer still has [upstream advisories](docs/RELEASE.md#installer-dependency-review). Review them before distributing a build.

## Earlier versions

Dates refer to the original builds. Several versions shipped on the same day.

| Version | Date | What changed |
| --- | --- | --- |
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

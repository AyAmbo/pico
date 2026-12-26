# Release history

[pico home](README.md) · [Guides](docs/README.md) · [Screenshots](docs/GALLERY.md)

## 0.1.18 · 26 December 2026

**[Navigate long conversations](docs/SESSIONS.md#reading-long-conversations)**. Chat opens on recent work. Expand a finished turn to inspect its tools, search your prompts or switch to Detailed for the full sequence.

- Track working time, thinking, individual tool calls, compaction, pauses and approvals.
- Keep a new session’s model and thinking level through setup and restarts, even before sending a message.
- Choose **Diagnostics**, **Ask** or **Work** in [Side chat](docs/SESSIONS.md#side-chat). Inspect project files, run an independent task or edit a private copy. Empty replies get a single retry with tools disabled.
- Retry failed image previews. Running tool cards no longer carry a side-chat shortcut.

## Earlier versions

Dates refer to the original builds. Several versions shipped on the same day.

| Version | Date | What changed |
| --- | --- | --- |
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

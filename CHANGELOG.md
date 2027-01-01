# Release history

[pico home](README.md) · [Guides](docs/README.md) · [Screenshots](docs/GALLERY.md)

## 0.1.35 · 1 January 2027

- **[MCP](docs/MCP.md)** — Manage servers and tool permissions per session. Connections survive container replacement, and session-only tools stay local.
- **[Shared workspaces](docs/COLLABORATION.md#shared-group-workspace)** — Give group members read or write access to `/shared` while keeping each `/workspace` private.
- **[Compaction](docs/SESSIONS.md#automatic-compaction)** — Click the context meter to adjust token limits. Pico shows when it’s summarizing and can retry a request that filled the context window.
- **[Chat](docs/SESSIONS.md#reading-long-conversations)** — Fixed the three chat views and disappearing command suggestions. Long chats, model changes in stopped sessions and Metrics are faster.

**Upgrading** — Finish active work, close pico and [back up `pico-data`](docs/GETTING_STARTED.md#back-up-and-restore). If an earlier version lost an MCP configuration, [import it once](docs/MCP.md#move-or-recover-a-setup).

## Recent releases

| Version | Highlights |
| --- | --- |
| 0.1.34 | Skill groups, live tool previews and queued agent messages |
| 0.1.33 | Model access controls, system instructions and task delegation |
| 0.1.32 | Safer container changes, draft recovery and keyboard navigation |

[Full release notes and upgrade guidance for 0.1.34 and earlier](docs/RELEASE_ARCHIVE.md)

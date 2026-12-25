# How pico works

pico is an Electron desktop app. The main process owns profiles, files, Podman and pi. A React renderer displays session state through a typed preload API. Closing or rebuilding a renderer does not transfer ownership of a running agent.

## Where to start

| Component | Responsibility |
| --- | --- |
| [Main process](../src/main/index.ts) and [services](../src/main/services.ts) | Portable data location, windows, app lifecycle and profile operations |
| [Preload](../src/preload/index.ts) and [IPC contracts](../src/shared/ipc.ts) | Allowed requests, results and events |
| [Pi updater](../src/main/pi/updater.ts) | Isolated npm installation, offline verification and activation in the portable runtime |
| [Session service](../src/main/sessions/session-service.ts) | Profile-scoped sessions, grants, forks, imports and deletion |
| [Controller](../src/main/sessions/controller.ts) | A single session’s driver, streaming, approvals and serialized transitions |
| [Transcript reader](../src/main/sessions/transcript.ts) | Incremental JSONL reads, message validation, metadata and lazy images |
| [Launch plan](../src/main/sessions/launch.ts) and [container runtime](../src/main/container/runtime.ts) | Mounts, environment, networking and ownership checks |
| [Permission rules](../src/shared/policy.ts) and [bridge](../src/bridge/pico-bridge.ts) | Tool decisions, interactive approvals, inventory, metrics and branch state |
| [Renderer](../src/renderer/App.tsx) | Session list, chat, terminal, settings and dashboards |

## A session from start to stop

1. The session service reads profile defaults and session overrides. The launch plan resolves approved grants, enabled resources and network settings.
2. The runtime verifies container ownership. It reuses a matching worker or creates one with the new configuration. Restricted networking starts in a separate helper before the worker joins its network namespace.
3. One pi process controls the session. Chat uses JSONL RPC. Terminal uses a pseudo-terminal. A handoff waits for idle and checks the requested branch before accepting new input.
4. The bridge records the active leaf and reports progress. JSONL remains the source of persisted history. Historical batches can restore a preview without replacing a manual title or marking the session active. Large tool images are read on demand.
5. The controller serializes driver changes. A restriction interrupts the run and confirms that the old container stopped. Cleanup failure keeps the session available for retry. A concurrent user stop takes precedence over an automatic restart.

## Data and trust

The AppImage seeds pi only when the portable runtime has no installed version. Profile folders hold pi settings, credentials and sessions. Machine-local approvals are kept separately. A session owns its workspace, original attachments, transcripts and runtime state. An ordinary container stop keeps its writable layer. Deletion or recreation can discard that layer.

A fork checks the complete transcript, asks pi to branch a private copy and copies the workspace and attachments before saving metadata. Exports copy from an open file descriptor to a temporary file beside the target, then rename it into place.

See [security considerations](../SECURITY.md) for what extensions, shell commands and host sessions can access. The [release checklist](RELEASE.md) explains how to exercise these paths.

# How pico works

[pico home](../README.md) · [Guides](README.md) · [Build and test](BUILD.md)

pico is an Electron desktop app. The main process owns profiles, files, Podman and pi. A React renderer displays session state through a typed preload API. Closing or rebuilding a renderer does not transfer ownership of a running agent.

## Session architecture

```
pico (Electron main)                                     session container (podman)
 ├─ SessionController ── podman exec -i ───────────────▶  one pi SDK session
 │    ├─ Chat      ◀─────────────────────────────────▶  commands and streamed events
 │    └─ Terminal  ◀─────────────────────────────────▶  pi InteractiveMode
 ├─ pico-bridge (pi extension, loaded into every pi) ◀──  permissions · approvals · inventory · metrics
 ├─ policy files (read-only mount)                        /workspace       ← session workspace
 ├─ group files (optional mount)                          /shared          ← group workspace (ro/rw)
 ├─ transcript tailer                                     /grants/<name>   ← granted folders (ro/rw)
 └─ podman image + network rules                          /pico/{agent,session,state,runtime,policy}
```

## Where to start

| Component | Responsibility |
| --- | --- |
| [Main process](../src/main/index.ts) and [services](../src/main/services.ts) | Portable data location, windows, app lifecycle and profile operations |
| [Preload](../src/preload/index.ts) and [IPC contracts](../src/shared/ipc.ts) | Allowed requests, results and events |
| [Pi updater](../src/main/pi/updater.ts) | Isolated pnpm installation, offline verification and activation in the portable runtime |
| [Session service](../src/main/sessions/session-service.ts) | Profile-scoped sessions, grants, forks, imports and deletion |
| [Controller](../src/main/sessions/controller.ts) | Session process lifecycle, streaming, approvals and branch recovery |
| [Session host](../resources/bridge/session.mjs) and [UI adapter](../resources/bridge/session-ui.mjs) | One pi SDK session with structured commands, interactive terminal input and shared dialogs |
| [Transcript reader](../src/main/sessions/transcript.ts) | Incremental JSONL reads, message validation, metadata and lazy images |
| [Launch plan](../src/main/sessions/launch.ts) and [container runtime](../src/main/container/runtime.ts) | Mounts, environment, networking and ownership checks |
| [Templates](../src/main/container/templates.ts) and [installed software](../src/main/container/software.ts) | Validated package lists, cached image builds, session tools and in-container APT restoration |
| [Permission rules](../src/shared/policy.ts) and [bridge](../src/bridge/pico-bridge.ts) | Tool decisions, interactive approvals, inventory, metrics and branch state |
| [Renderer](../src/renderer/App.tsx) | Session list, chat, terminal, settings and dashboards |

## A session from start to stop

By default, opening a session reads a snapshot from storage and records the visit separately from work. The [model picker](../src/main/sessions/model-selection.ts) reads profile metadata and the active branch. A selection made while stopped is applied after branch restoration and before pi receives a request. An explicit start, terminal selection or action requiring pi enters the launch sequence. **When opening a session** also starts it on entry to a conversation.

1. The session service reads profile defaults and session overrides. The launch plan resolves approved grants, enabled resources and network settings.
2. The runtime verifies container ownership. It reuses a matching worker or creates one with the new configuration. Restricted networking starts in a separate helper before the worker joins its network namespace.
3. The controller starts a single pi SDK host and checks its saved branch before accepting input. Chat subscribes to structured SDK events. Terminal connects xterm to pi’s InteractiveMode through the same JSONL pipe. A new terminal view receives a fresh render of the live component tree. An identifier on every frame prevents delayed input or output from reaching a later view.
4. The bridge records the active leaf and reports progress. JSONL remains the source of persisted history. Historical batches can restore a preview without replacing a manual title or marking the session active. Large tool images are read on demand.
5. The controller serializes runtime changes. A restriction interrupts the run and confirms that the old container stopped. Cleanup failure keeps the session available for retry. A concurrent user stop takes precedence over an automatic restart.

## Live session behavior

Switching views leaves the process, transcript, queued input and extension instances in place. The SDK host binds the extension UI once. Both views use the same pending requests, and a response or cancellation settles each request exactly once. Custom terminal components stay in pi. A genuine session change such as `/new` or `/resume` replaces the SDK session and its event subscriptions.

The session host and SDK run together inside the existing container or an explicitly approved host session. Neither view opens a network listener. The host checks pi’s resource restrictions before loading extensions. After a pi upgrade, verify the interactive rendering and extension binding interfaces with the shared-session test.

## Container reuse

The profile library stores named revisions. Each session saves a complete copy of its selected recipe. A hash of the generated Containerfile, including the base image tag, lets equivalent recipes share one local build. Network helpers and the updater always use the minimal base. A missing custom build requires an explicit user action.

Template workers mount the managed pi versions read-only and choose the version when launching the session host. The updater stages downloads outside this mount. The worker identity includes mounts, image and effective network settings. Changing model context alone keeps the existing worker. Positive resource limits can be applied with Podman update and checked after startup. Older sessions keep their original mounts and creation labels until they opt in.

The session tools directory is private to the session. After the worker’s network is ready, pico initializes its Python environment and checks selected APT packages as the session user. Inspection compares manual APT selections to the clean image and scans Python and npm metadata inside the worker. A failed restore reports missing packages and supports retry. The main process never runs the session’s installed programs on the desktop.

## Session files and inference

[Session files](../src/main/sessions/session-files.ts) prepares enabled resources in a fresh directory before each pi launch. The worker has a session-local agent directory. Its changes never merge into the profile. The profile’s credentials and model configuration stay outside that mount.

[ModelService](../src/main/sessions/model-service.ts) starts a separate Podman helper with the session’s network namespace and resolver settings. The desktop controls the allowed models over stdin. The worker uses a session-specific Unix socket for model metadata and streaming requests. The [provider adapter](../resources/bridge/model-provider.js) exposes only approved models. The [service](../resources/bridge/model-service.mjs) resolves each request against its own approved catalog and handles authentication through pi.

The [session bridge](../resources/bridge/session.mjs) assembles instruction overrides per run. It keeps the latest prompt in memory. [Task reports](../src/main/sessions/tasks.ts) are associated with a unique user task marker on the destination branch. Loading a report cannot launch a worker.

## Agent access and side conversations

A profile owns its groups, scopes and activity log. The host signs the profile ID, layout and authorization data together with a machine-local key. An unverified import keeps the group layout and starts with Pico access disabled. The main process binds a request to its controller, checks the active profile and resolves the most specific rule. Approval decisions live in the host. Pending messages are held in memory and checked again at delivery. Agent messages use a labeled pi custom message so a leading command cannot become a user slash command.

The [group store](../src/main/sessions/collaboration-store.ts) records each member’s folder access when it joins. A group owns its files independently of its members. Only the chosen folder is mounted into a container. While a change is pending, the bridge uses the intersection of the current mount and the saved grant. Group file browsing uses the active profile and group ID directly, so the owner can manage files without starting a worker.

The guide uses the existing read-only policy mount. The file tool accepts only exact published guide paths with matching canonical destinations. Turning it on leaves the worker mount set unchanged. The prompt preview uses the same generator as the bridge.

Chat indexes the active branch and builds display rows for a recent window. It mounts only nearby rows in long lists. The main process owns turn timing and selection state. Before pi flushes the first exchange, pico saves explicit model and thinking choices in session metadata. Stored screenshots load on demand.

Side chat runs an independent stream and tool loop through the session’s model runtime. It has its own cancellation signal and history. The main process checks the selected mode, the active session’s tool policy and approved project roots on each operation. File access uses verified descriptors. Only shared container Work can request a command. The container runs it through pi’s shell tool after authorization. Private copies stay outside the main container mounts. Promotion prepares the new transcript and any private files before listing the destination session.

## Data and trust

The AppImage seeds pi only when the portable runtime has no installed version. Profile folders hold pi settings, credentials and sessions. Machine-local approvals are kept separately. A session owns its workspace, original attachments, transcripts and runtime state. An ordinary container stop keeps its writable layer. Deletion or recreation can discard that layer.

A fork checks the complete transcript, asks pi to branch a private copy and copies the workspace and attachments before saving metadata. Exports copy from an open file descriptor to a temporary file beside the target, then rename it into place.

See [security considerations](../SECURITY.md) for what extensions, shell commands and host sessions can access. The [release checklist](RELEASE.md) explains how to exercise these paths.

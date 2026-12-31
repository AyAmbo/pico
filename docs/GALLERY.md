# Screenshot gallery

[pico home](../README.md) · [Guides](README.md) · [FAQ](FAQ.md) · [Release history](../CHANGELOG.md)

[Sessions](#sessions) · [Providers](#providers-and-models) · [Permissions](#permissions) · [Containers](#containers) · [Metrics](#metrics) · [Profiles and appearance](#profiles-and-appearance)

Open an image to see it at full size. The examples use disposable profiles, a mock model and sample data.

## Sessions

![A side conversation about a failing test case beside the main conversation](screenshots/side-chat.png)

**[Side chat](SESSIONS.md#side-chat)** lets you ask a follow-up without adding it to the main conversation. Add the answer to your main draft when you want to share it with the agent.

| [Work in a side chat](SESSIONS.md#project-access-and-work) | [Conversation history](SESSIONS.md#reading-long-conversations) |
| --- | --- |
| ![A proposed test fixture waiting for approval in the side chat](screenshots/side-work.png) | ![Short answers with expandable work and a prompt navigator](screenshots/timeline.png) |
| Review the file and contents before allowing a change. | Open a work summary or jump straight to an earlier prompt. |

| [Markdown chat](SESSIONS.md) | [Pi terminal](SESSIONS.md#chat-and-terminal) |
| --- | --- |
| ![Test results and a table of missing cases](screenshots/chat.png) | ![The same test run in the interactive terminal](screenshots/terminal.png) |
| Review tool calls and formatted answers. | Press **Ctrl+J** to switch views while a task runs. |
| **Session list** | **Slash commands** |
| ![Activity indicators and archived conversations in the sidebar](screenshots/sidebar-states.png) | ![Command suggestions in the chat composer](screenshots/slash-menu.png) |
| Find active, interrupted and archived sessions. | Type `/` to see commands, skills and prompt templates. |
| **Workspace** | **Tool calls** |
| ![Files in a session workspace](screenshots/files.png) | ![Commands, results and answer timings in chat](screenshots/chat-tools.png) |
| Inspect files in the workspace or a shared folder. | Open a call to check its arguments and output. |

### [Review a file from chat](WORKSPACE.md)

![A link in chat opens notes.md with line three highlighted](screenshots/review.png)

Search the file, quote lines into your draft or open it in Files. The session can stay stopped.

| [System instructions](SESSIONS.md#system-instructions) | [Delegate a task](COLLABORATION.md#delegate-a-task) |
| --- | --- |
| ![Editing project rules and reviewing the token estimate](screenshots/instructions.png) | ![Assigning a keyboard navigation review to a temporary worker](screenshots/delegate.png) |
| Preview changes and save them for the next run. | Choose a worker and review its report separately. |

## Providers and models

![Editing the context window and image input for one of two model variants](screenshots/providers.png)

[Connect a provider](PROVIDERS.md), compare exact token limits and star a model for new sessions.

## Permissions

| [Tool permissions](PERMISSIONS.md#choose-tool-permissions) | [Approvals](PERMISSIONS.md#choose-tool-permissions) |
| --- | --- |
| ![Built-in pi tools and their session overrides](screenshots/permissions.png) | ![An approval request in the conversation](screenshots/approval.png) |
| Change a profile default for just this session. | Review a proposed action before it runs. |
| **[Folder access](PERMISSIONS.md#share-a-folder)** | **[Extensions](PERMISSIONS.md#extensions)** |
| ![Read-only and read-write folder controls](screenshots/access.png) | ![Extension packages in a profile](screenshots/extensions.png) |
| Share a folder and revoke access later. | Manage packages from npm, Git or a local folder. |
| **[Skill library](PERMISSIONS.md#import-and-manage-skills)** | **[Review an import](PERMISSIONS.md#import-and-manage-skills)** |
| ![Nested skill groups with selection and activation controls](screenshots/skills.png) | ![Reviewing the instructions and files in a skill ZIP](screenshots/skill-import.png) |
| Move, export or toggle a selection across groups. | Choose which skills to copy into the profile. |
| **[Agent guidance](COLLABORATION.md#pico-permissions)** | **[Group rules](COLLABORATION.md#messaging)** |
| ![Optional read-only guide and prompt controls](screenshots/pico-permissions.png) | ![Different permissions for discovering, reading and messaging sessions](screenshots/group-permissions.png) |
| Choose how much the agent knows about pico. | Decide what agents in the group can share. |

## Containers

| [Overview](CONTAINERS.md#manage-containers-across-profiles) | [Session settings](NETWORKING.md) |
| --- | --- |
| ![Running containers and resource use across profiles](screenshots/containers.png) | ![Resource, port forwarding and network settings](screenshots/container.png) |
| Check CPU, memory, traffic and open ports. | Preview a website or limit network access. |
| **[WireGuard DNS](NETWORKING.md#choose-wireguard-dns)** | **[Connection test](NETWORKING.md#test-a-wireguard-connection)** |
| ![Custom VPN DNS servers with optional Google backup](screenshots/wireguard-dns.png) | ![Connection report for an offline test peer](screenshots/wireguard-test.png) |
| Choose primary and backup DNS servers. | Distinguish an offline peer from a failed lookup. |
| **[Templates](CONTAINERS.md#choose-a-container-template)** | **[Installed software](CONTAINERS.md#keep-tools-across-container-changes)** |
| ![Built-in templates and their build status](screenshots/templates.png) | ![Software and storage used by one session](screenshots/software.png) |
| Start with a built-in template or customize one. | Choose packages to restore after a container change. |

### [Multiple WireGuard connections](NETWORKING.md#connect-multiple-wireguard-networks)

![Two additional WireGuard connections with their own network ranges](screenshots/wireguard-routes.png)

Use separate tunnels for private servers while the primary VPN handles internet traffic.

## Metrics

| [Usage overview](SESSIONS.md#models-and-metrics) | [Model comparison](SESSIONS.md#models-and-metrics) |
| --- | --- |
| ![Daily token totals, estimated costs and latency](screenshots/metrics.png) | ![Model and tool tables below throughput charts](screenshots/models.png) |
| Review token use, cache hits and estimated costs. | Compare response times and output speed. |
| **Compact view** | **Light theme** |
| ![Narrow model comparison with labeled values](screenshots/models-narrow.png) | ![Chat and per-answer metrics in the light theme](screenshots/chat-light.png) |
| Read the same measurements in a narrow window. | Inspect token counts and timings below each answer. |

## Profiles and appearance

| [Profiles](GETTING_STARTED.md#move-a-profile) | [Appearance](WORKSPACE.md#appearance-and-commands) |
| --- | --- |
| ![Profile management and import options](screenshots/profiles.png) | ![Six pairs of light and dark themes](screenshots/settings-light.png) |
| Keep projects, credentials and extensions separate. | Choose light and dark palettes independently or create your own. |

### [Create your own theme](WORKSPACE.md#appearance-and-commands)

![The Studio theme pairs an orange light palette with a blue dark palette](screenshots/custom-theme.png)

Switch palettes with **Ctrl+Alt+A**. **System** follows your desktop and keeps your choice for each mode.

### Session startup and cleanup

![Session settings with on-demand startup and both cleanup rules switched off](screenshots/automatic-cleanup.png)

Choose [when pi starts](SESSIONS.md#starting-a-session) and set separate [cleanup intervals](CONTAINERS.md#automatic-cleanup) for archiving sessions and deleting stopped containers. Both cleanup rules start off.

[Back to the gallery index](#screenshot-gallery) · [Get started](GETTING_STARTED.md)

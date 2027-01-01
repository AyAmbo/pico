# Groups and agent collaboration

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Group sessions

Open the arrow beside **New session** and choose **New group**. Drag sessions into a group, reorder them, or use **Move to group**. The plus on a group creates a session there. Forks follow their parent’s group when you accept any resulting access changes. Ungrouping keeps the sessions. Use `@`, drag a session into the composer, or paste a copied session link to mention another conversation.

Groups start with file sharing off. Mentions do not grant access. If you only want to check progress yourself, open [Side chat](SESSIONS.md#side-chat). No agent-to-agent permissions are required.

## Shared group workspace

Turn on **Shared workspace** when creating a group or open **Group actions → Shared workspace**. Each container keeps its private `/workspace`. Members with access see the same persistent folder at `/shared`. For example, give an implementer **Read & write** and a reviewer **Read-only** so they can work from the same files without sharing drafts or conversations.

- Set **New members** to **Off**, **Read-only** or **Read & write**. The first time you enable sharing, pico suggests read-only access. Changing the default affects future joins. Use the bulk button to apply it to everyone, or change individual rows. You can also change one member from its **Access** tab.
- **Tell agents about /shared** adds a brief note about the folder and access mode. It works independently of the session guide and respects **Pause all Pico access**. Messaging permissions stay separate.
- Click the shared folder icon on the group to browse, add or edit files yourself, even with no running sessions. Members with access also have **Files → Shared**. Writes and deletions affect everyone. Coordinate simultaneous edits. Relative Markdown links also work in the group browser when the group has no members.
- Adding access can wait for current work to finish. Reducing access or moving out of the group can interrupt running work. A mount change can recreate the container. Host sessions have no group mounts and their shells run directly on the host.

Before you make a change that would cut off an unsaved shared edit, pico offers **Save file**, **Save a copy**, **Discard edits** or **Cancel**. If another writer has changed the file, the original stays on disk and your edits stay open for recovery.

Leaving a group removes that session’s group access. Rejoining uses the current default. Turning off sharing clears member grants and keeps the files under `shared/<group-id>` inside the profile. Use **Group actions → Browse shared files** to open them. Ungrouping also keeps that folder, accessible from the profile in your file manager. Review permissions again after importing a profile on a different computer.

## Delegate a task

Choose **⋯ → Delegate task & reports** in a container session. Opening the panel or reading a report leaves stopped sessions stopped.

1. Choose another idle container session in the profile or a **New temporary session**. An existing session receives the task in its own conversation, with its own model, files and permissions.
2. For a new worker, choose the model and thinking level. The worker starts with a separate conversation, the source template, network and pi rules. Only the primary model is approved initially. Add task instructions or inherit the source instructions in **Instructions and files**.
3. Choose a private copy of `/workspace` or grant selected linked folders read-only or read-write. A copy skips symlinks, Git metadata and common dependency and cache directories. Writes to a linked project change the original. A read-only folder cannot be shared as writable.
4. **Start & delegate** starts the destination if necessary. **Reports** shows task status and the final reply. Open the worker to review details, copy the report, or add it to your draft. You decide when to send it.

Optional automatic archiving applies only to a successful, idle temporary worker. Its history and workspace remain available. Tasks interrupted by stopping pi or switching profiles are not automatically resubmitted. Reports remain in the source session’s data even if the worker is removed.

This is a user action. To allow autonomous messages, set separate permissions below.

## Pico permissions

Open **Settings → Permissions → Pico** for profile defaults or **Permissions → Pico** in a session to override them. [Pi and extension permissions](PERMISSIONS.md) are separate.

All agent-facing Pico features start off. Under **Pico**, choose what the agent can do.

- **Agent awareness** makes a read-only guide available at `/pico/policy/info/README.md` in containers. The agent can use `read` to follow links to individual topics. The reminder, software, network, limits and `pico_info` tool are optional. [System instructions](SESSIONS.md#system-instructions) work independently.
- **Manage this session** controls requests for model changes, local ports, resources, network, templates, APT software, idle timeouts and folders. **Ask** shows the proposed change. **Allow** can apply it automatically. You always choose a linked folder. A temporary idle hold can expire on a deadline or when a specified container process exits. You can release it under **Container**.
- **Other sessions** controls outgoing discovery, reading visible conversation text, communication, steering and management of model, reasoning level and idle timeout. Set a rule for a session, a named group, the current group or the entire profile. The first matching scope in that order wins. Each rule covers all five actions. Session-specific lists replace the inherited list.
- **Activity** records requests and settings changes. You can undo the latest recorded idle-timeout change if the value is still current. **Pause all Pico access** suspends the agent’s Pico capabilities while keeping your choices.

To review requests, open **Permissions → Pico → Show activity**. Check the requesting session, destination and outcome. A message accepted for delivery may still be waiting for the recipient to finish working.

## Messaging

In **Permissions → Pico → Other sessions**, give the sending agent **Communicate** access to the recipient. Give the other agent its own rule if you want replies. A new message requires a running recipient. Pico asks before sending across different environments or to an agent with extra access.

- **Follow-up** is the default. The recipient finishes its current run, then starts a new turn with the message.
- **Steer** is for urgent corrections. Enable **Allow agent steering** in the sender’s rule, using **Ask** or **Allow**. This starts off, including for existing rules. The current model response and its tools finish first. A steer you typed takes priority over an agent’s steer.

Agents use `pico_send` for both. The optional `delivery` field accepts `followUp` or `steer`. An idle recipient can start either immediately. **Queued** means Pico accepted the message. **Delivered** means pi received it. A reply is a separate message.

Open an incoming message above the recipient’s composer to read it, change its timing, **Postpone** until you choose **Resume delivery**, or **Cancel message**. Choosing **Steer** yourself applies only to that message. The message keeps its sender and never becomes a user prompt or approval.

While the profile stays open, queued messages survive automatic restarts and idle stops. The sender can go idle. A stopped recipient waits for you to start it. When permissions change, Pico checks access again. This includes changes to the MCP servers available to either session, including template-specific servers. Open **Review** in the recipient’s chat to approve a message once or cancel it. Revoking the required permission, pausing messaging, explicitly stopping or interrupting either session, switching profiles or quitting Pico cancels pending delivery. Pico keeps pending text in memory and records delivery status in **Show activity**.

Messaging warns every 12 outgoing messages by default. Choose **Off** for unlimited exchanges or **Pause** to require approval before continuing beyond the threshold. Optional token and cost budgets use reported session usage since the first outgoing message in this app run or the last reset. They check at send time. They are not hard billing caps. Pause messaging manually at any time.

For example, put *Implementation* and *Review* in a group. Give *Review* permission to read the visible conversation in *Implementation* and set **Communicate** to **Ask** for a proposed reply. Leave **Manage settings** off. Use a session-specific rule if other sessions will join the group.

See [example rules](GALLERY.md#permissions) and [what agents can share](../SECURITY.md#agent-communication-and-side-chats).

# Groups and agent collaboration

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Group sessions

Open the arrow beside **New session** and choose **New group**. Drag sessions into a group, reorder them, or use **Move to group**. The plus on a group creates a session there. Forks follow their parent’s group when you accept any resulting access changes. Ungrouping keeps the sessions. Use `@`, drag a session into the composer, or paste a copied session link to mention another conversation.

Grouping and mentioning sessions grant no access by themselves. If you only want to check progress yourself, open [Side chat](SESSIONS.md#side-chat). No agent-to-agent permissions are required.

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
- **Other sessions** controls outgoing discovery, reading visible conversation text, communication and management of model, reasoning level and idle timeout. Set a rule for a session, a named group, the current group or the entire profile. The first matching scope in that order wins. Each rule covers all four actions. Session-specific lists replace the inherited list.
- **Activity** records requests and settings changes. You can undo the latest recorded idle-timeout change if the value is still current. **Pause all Pico access** suspends the agent’s Pico capabilities while keeping your choices.

To review requests, open **Permissions → Pico → Show activity**. Check the requesting session, destination and outcome. A message accepted for delivery may still be waiting for the recipient to finish working.

## Messaging

For two-way cooperation, give each agent **Communicate** access to the other. A recipient must be running. Busy recipients receive queued messages after their current run. Pico asks before sending across different environments or to an agent with extra access. Stopping either session, aborting its run or revoking access cancels pending delivery.

Messaging warns every 12 outgoing messages by default. Choose **Off** for unlimited exchanges or **Pause** to require approval before continuing beyond the threshold. Optional token and cost budgets use reported session usage since the first outgoing message in this app run or the last reset. They check at send time. They are not hard billing caps. Pause messaging manually at any time.

For example, put *Implementation* and *Review* in a group. Give *Review* permission to read the visible conversation in *Implementation* and set **Communicate** to **Ask** for a proposed reply. Leave **Manage settings** off. Use a session-specific rule if other sessions will join the group.

See [example rules](GALLERY.md#permissions) and [what agents can share](../SECURITY.md#agent-communication-and-side-chats).

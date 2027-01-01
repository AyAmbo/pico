# Access, permissions and extensions

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Share a folder

Each container session has a private `/workspace`. To share a project on your computer, open the session’s **Access** tab and choose **Give access to a folder…**. New grants are read-only. Choose read-write only when you want the agent to change the original files. The agent sees linked folders under `/grants/`.

To share files inside the profile, enable a [shared group workspace](COLLABORATION.md#shared-group-workspace). The session’s **Access** tab controls its access to `/shared` separately from linked folders.

Removing access can interrupt a running task. If pico cannot confirm that a container stopped, choose [Retry Stop](FAQ.md#why-is-the-container-status-unknown) and verify its state in [Containers](CONTAINERS.md#manage-containers-across-profiles) before continuing.

## Choose tool permissions

**Settings → Permissions** sets profile defaults. A session’s **Permissions** tab overrides them. Use the search field to find a rule, or **Overrides only** to review local changes.

| Section | What it controls |
| --- | --- |
| **Pi** | Built-in tools such as `read`, `edit` and `bash`, standalone skills, [system instructions](SESSIONS.md#system-instructions) and container model access |
| **Extensions** | Installed extensions and the tools, commands, skills and templates they provide |
| **MCP** | [Server connections](MCP.md), access to individual tools and the default for new MCP tools |
| **Pico** | Optional [agent guidance, settings requests and access to other sessions](COLLABORATION.md#pico-permissions) |

Choose **Allow**, **Ask** or **Off** for a tool. With **Ask**, review the call in the conversation and approve it once, approve it for the session or deny it. **Details** shows the proposed input. **Allow for session** also approves later calls to that tool in the same session, including calls with different arguments. Folder restrictions and explicit denials still apply. For example, choose **Ask** for `bash` if you want to review shell commands before they run.

## Model access

Open a container session’s **Permissions → Pi → Model access**. This controls the profile models available to pi, side chat, extensions and subagents in that worker.

| Choice | Available through pico |
| --- | --- |
| Current model only | The primary model you select in pico. This is the default. |
| Current + selected | The primary model plus the models you check, for example a smaller review model. |
| All profile models | All models configured for this profile, including models you add later. |

Use the model picker in the session header to change the primary model. The terminal and extensions can select from the approved set. Revoking a model can cancel requests using it. Additional approvals are local to this machine.

Pico’s separate model service uses the same network path as the session. A worker can request inference from approved models and incur charges. This setting does not prevent arbitrary software using its own credentials or contacting other services allowed by the network.

## Import and manage skills

A skill is a set of instructions in a `SKILL.md` file. For a ZIP of skills, use the skill library. Use **Extensions** for packages that load code into pi.

1. For one session, open **Permissions → Pi → Skills → Import & manage skills**. For the whole profile, open **Settings → Skills**.
2. Select **Import ZIP or SKILL.md** or **Import folder**. Choose the ZIP or folder to keep references and scripts with each skill. Selecting just `SKILL.md` copies only that file.
3. Review the instructions and file list. Select the skills to copy. You can enter a group path such as `Development/Workflows` or keep the groups from a pico ZIP. **Enable for this session** starts checked. Profile imports start disabled unless you choose to enable them.
4. If pi is already running, use the restart button to reload commands after the current turn. Type `/skill:` in Chat or Terminal and choose the skill.

### Organize existing skills

In **Settings → Skills**, select the checkboxes beside your ungrouped skills, click **New group**, enter `Development/Workflows` and click **Create group**. The skills move into **Workflows** under **Development**. All sessions share the organization. Each skill keeps its current on/off settings.

- **Move to…** places the selection in another group or in **Ungrouped**. You can also drag a skill, a selection or a group onto a group heading.
- Open **…** on a group to add a subgroup, rename, move or dissolve the group. Dissolving moves the contents up one level and keeps the skills.
- Search by name, description or group and filter by **Enabled** or **Disabled**. Start with `/skill:` to match commands only. With filters active, group selection and activation apply only to matches.
- Click a skill’s name to preview it. In **Profile defaults**, you can also edit its instructions. Changes affect the profile copy in every session. The original source stays unchanged.

### Choose which skills pi can use

Use the switches, select several skills and click **Enable** or **Disable**, or apply an action to a whole group including its subgroups. Group actions affect the current members once. Adding a skill later keeps its existing setting.

In a session’s library, **This session** changes only that session’s choices. Use the reset arrow or select several skills and click **Use defaults** to follow the profile again. Switch to **Profile defaults** to organize skills or change defaults for all sessions. Manage extension-supplied skills under **Permissions → Extensions**.

### Export and recover

**Export ZIP** includes selected instructions, supporting files, executable flags and group paths. Check the files before sharing them. The archive excludes permissions, removed skills, hidden files and other profile data. Import it through the same review screen. Each ZIP can contain up to 32 MB and 1,500 files including its group list.

**Undo** reverses the most recent change while you stay in that library view. **Remove** moves copies to the profile’s `removed-skills` folder. Choose **Removed** to restore a copy later. Restored skills start disabled, including when you undo removal. Copies from older versions without saved group information return to **Ungrouped**.

Import trusted skills only. The importer copies files without running scripts. Once enabled, instructions can ask the agent to use its tools. Disabled skills are omitted from the container’s session copy. A host session or an explicitly linked folder can still provide another route to a file.

Use a UTF-8 `SKILL.md` with a YAML header containing `name` and `description`. The name becomes the command and must be unique. Imports accept up to 1,500 entries and 32 MB in total, with a 512 KB limit per `SKILL.md`. Links and special files are unsupported.

## Extensions

Install a package from npm or Git in **Extensions**, or use a local folder for an extension you maintain. Registry sources still use `npm:`, for example `npm:pi-subagents`. Pico includes pnpm and skips package lifecycle scripts by default. Choose a ready-to-run release. Newly published packages may take 24 hours to become available.

Go to **Extensions → Install from folder…** and choose the extension’s folder. You can also paste
an absolute folder path into **Package source** and click **Install**. Pico copies the folder into the
active profile without its Git metadata or `node_modules`. After editing your source, install from
the same folder again. To load it in a running session, choose **⋯ → Restart pi** in that session.

Pico builds a session copy of enabled extensions, their dependencies, skills and prompt templates. Turning off an extension package also hides its bundled resources and preserves their individual settings. When a running session has pending changes, the old files may remain accessible until pi restarts after the current work. Stop the session and verify its state if access needs to end immediately. Files previously copied to another folder are unaffected.

For `pi-subagents`, pico supplies the installed pi location for background runs and makes the approved models available to children. Set additional [model access](#model-access) before choosing a different model for a role.

Pi’s file tools can read enabled skill and template files, including supporting files in dedicated
skill folders.
For `pi-subagents`, they can also read that session’s `subagent-artifacts` directory. The extension
writes its own results there, and file tools still follow the configured Allow, Ask or Off decision.
Other extensions can return content directly or store files in the session workspace under its
normal file permissions.

Extensions run as code inside the session. A subagent started by an extension shares the session’s
container mounts and network policy. Its tool list and interactive features depend on the extension.
Use Terminal for extension commands that require a custom terminal interface.

## Trust and access

- **Container sessions** use Podman mounts and network rules. Tool permissions add checks for pi commands. A shell or extension can use other interfaces within the container. Run only trusted extensions and choose the narrowest folder grants you need.
- **Credentials** for profile models and the original provider configuration stay outside the session container. A separate service handles authentication and token refresh. Treat profile folders, WireGuard files, exports and chat attachments as private.
- **Host mode** is off by default. Enabling it in **Settings → Sessions** allows sessions, shell commands and extensions to run directly on the desktop. If Podman is unavailable, extension operations and other profile tools may also run on the host. Turning the setting off leaves existing drivers running. Stop them explicitly.
- **Local approvals** use a machine-local key outside the portable folder. Imported host sessions and folder grants require approval on this computer.

See [security reporting and trust boundaries](../SECURITY.md) for more detail.

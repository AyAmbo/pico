# Access, permissions and extensions

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Share a folder

Each container session has a private `/workspace`. To share a project on your computer, open the session’s **Access** tab and choose **Give access to a folder…**. New grants are read-only. Choose read-write only when you want the agent to change the original files. The agent sees linked folders under `/grants/`.

Removing access can interrupt a running task. If pico cannot confirm that a container stopped, choose [Retry Stop](FAQ.md#why-is-the-container-status-unknown) and verify its state in [Containers](CONTAINERS.md#manage-containers-across-profiles) before continuing.

## Choose tool permissions

**Settings → Permissions** sets profile defaults. A session’s **Permissions** tab overrides them. Use the search field to find a rule, or **Overrides only** to review local changes.

| Section | What it controls |
| --- | --- |
| **Pi** | Built-in tools such as `read`, `edit` and `bash`, plus standalone skills |
| **Extensions** | Installed extensions and the tools, commands, skills and templates they provide |
| **Pico** | Optional [agent guidance, settings requests and access to other sessions](COLLABORATION.md#pico-permissions) |

Choose **Allow**, **Ask** or **Off** for a tool. With **Ask**, review the call in the conversation and approve it once, approve it for the session or deny it. **Details** shows the proposed input. **Allow for session** also approves later calls to that tool in the same session, including calls with different arguments. Folder restrictions and explicit denials still apply. For example, choose **Ask** for `bash` if you want to review shell commands before they run.

## Import and manage skills

A skill is a set of instructions in a `SKILL.md` file. For a ZIP of skills, use the skill library. Use **Extensions** for packages that load code into pi.

1. For one session, open **Permissions → Pi → Skills → Import & manage skills**. For the whole profile, open **Settings → Skills**.
2. Select **Import ZIP or SKILL.md** or **Import folder**. Choose the ZIP or folder to keep references and scripts with each skill. Selecting just `SKILL.md` copies only that file.
3. Review the instructions and file list. Select the skills to copy and optionally enter a group. **Enable for this session** starts checked. Profile imports start disabled unless you choose to enable them.
4. If pi is already running, use the restart button to reload commands after the current turn. Type `/skill:` in Chat or Terminal and choose the skill.

Click a skill’s name to preview or edit its instructions and group. Those changes affect the profile copy in every session. The source stays unchanged. Removing a skill moves its copy to `removed-skills` inside the profile.

Toggle individual skills or a whole group. In a session, use the reset arrow to follow the profile default again. Manage skills that came with an extension under **Permissions → Extensions**.

Import trusted skills only. The importer copies files without running scripts. Once enabled, instructions can ask the agent to use its tools. Turning a skill off controls pi’s skill list and command access. A shell with access to the profile may still read those files.

Use a UTF-8 `SKILL.md` with a YAML header containing `name` and `description`. The name becomes the command and must be unique. Imports accept up to 1,500 entries and 32 MB in total, with a 512 KB limit per `SKILL.md`. Links and special files are unsupported.

## Extensions

Install a package from npm or Git in **Extensions**, or use a local folder for an extension you maintain. Registry sources still use `npm:`, for example `npm:pi-subagents`. Pico includes pnpm and skips package lifecycle scripts by default. Choose a ready-to-run release. Newly published packages may take 24 hours to become available.

Go to **Extensions → Install from folder…** and choose the extension’s folder. You can also paste
an absolute folder path into **Package source** and click **Install**. Pico copies the folder into the
active profile without its Git metadata or `node_modules`. After editing your source, install from
the same folder again. To load it in a running session, choose **⋯ → Restart pi** in that session.

Pico loads enabled extensions, skills and prompt templates from the active profile. Pi’s file tools
can read enabled skill and template files, including supporting files in dedicated skill folders.
For `pi-subagents`, they can also read that session’s `subagent-artifacts` directory. The extension
writes its own results there, and file tools still follow the configured Allow, Ask or Off decision.
Other extensions can return content directly or store files in the session workspace under its
normal file permissions.

Extensions run as code inside the session. A subagent started by an extension shares the session’s
container mounts and network policy. Its tool list and interactive features depend on the extension.
Use Terminal for extension commands that require a custom terminal interface.

## Trust and access

- **Container sessions** use Podman mounts and network rules. Tool permissions add checks for pi commands. A shell or extension can use other interfaces within the container. Run only trusted extensions and choose the narrowest folder grants you need.
- **Credentials** are available to pi for provider access and token refresh. Other code in that container may also read them. Treat profile folders, WireGuard files, exports and chat attachments as private.
- **Host mode** is off by default. Enabling it in **Settings → Sessions** allows sessions, shell commands and extensions to run directly on the desktop. If Podman is unavailable, extension operations and other profile tools may also run on the host. Turning the setting off leaves existing drivers running. Stop them explicitly.
- **Local approvals** use a machine-local key outside the portable folder. Imported host sessions and folder grants require approval on this computer.

See [security reporting and trust boundaries](../SECURITY.md) for more detail.

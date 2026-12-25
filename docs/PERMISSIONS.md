# Access, permissions and extensions

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

## Share a folder

Each container session has a private `/workspace`. To share a project on your computer, open the session’s **Access** tab and choose **Give access to a folder…**. New grants are read-only. Choose read-write only when you want the agent to change the original files. The agent sees linked folders under `/grants/`.

Removing access can interrupt a running task. If pico cannot confirm that a container stopped, choose **Stop** again and verify its state in [Containers](CONTAINERS.md#manage-containers-across-profiles) before continuing.

## Choose tool permissions

**Settings → Permissions** sets profile defaults. A session’s **Permissions** tab overrides them. Use the search field to find a rule, or **Overrides only** to review local changes.

| Section | What it controls |
| --- | --- |
| **Pi** | Built-in tools such as `read`, `edit` and `bash` |
| **Extensions** | Installed extensions and the tools, commands, skills and templates they provide |
| **Pico** | Optional [agent guidance, settings requests and access to other sessions](COLLABORATION.md#pico-permissions) |

Choose **Allow**, **Ask** or **Off** for a tool. With **Ask**, review the call in the conversation and approve it once, approve it for the session or deny it. For example, choose **Ask** for `bash` if you want to review shell commands before they run.

## Extensions

Install a package from npm or Git in **Extensions**, or use a local folder for an extension you maintain.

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

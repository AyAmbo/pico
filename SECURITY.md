# Security

## Report a problem privately

Use the repository’s private vulnerability reporting feature if available. Otherwise, contact a repository maintainer through a private channel on the hosting service. If neither is available, open a public issue requesting a private contact method without including vulnerability details.

Include the pico and pi versions, Linux distribution, Podman version, session type, network mode and a minimal example using disposable data. Remove credentials, tokens, private keys, personal paths, transcripts and screenshots containing private information. Never attach a whole profile or VPN configuration.

## Before running a session

- Run pico as a regular desktop user with unprivileged user namespaces available. The AppImage launcher can fall back to disabling the Chromium sandbox when it cannot create a user namespace. Root launches also disable that sandbox. The Podman session is separate from the [Electron renderer sandbox](https://www.electronjs.org/docs/latest/tutorial/sandbox).
- Use rootless Podman where possible. Review enabled extensions and folder grants. Prefer read-only access and separate profiles for work with different credentials.
- Profile folders may include API keys, OAuth tokens, VPN secrets, chat history and executable extensions. Treat imported profiles and local packages as code from their author.
- Shell commands and extensions can use the container’s filesystem and network directly. Tool-level prompts cover calls made through pi’s tool interface. They cannot constrain arbitrary code running with the same access.
- Host mode allows commands and extensions to run with your desktop user’s privileges. When host mode is enabled, extension operations may run locally if Podman is unavailable. Stop active host sessions before turning it off.
- Direct LAN access and host-port exceptions allow connections outside the VPN. Configure only the endpoints the session needs. Local preview ports listen on loopback.
- [WireGuard DNS settings](docs/NETWORKING.md#choose-wireguard-dns) control who receives the session’s system lookups. Automatic fallback is off by default. A backup can see requested domain names during an outage. Connection tests query the listed resolvers and contact a fixed TLS endpoint through the tunnel.
- If pico cannot confirm that a worker stopped, treat its previous grants as active. Retry **Stop** and verify the worker’s status in Podman before relying on the change.

## Container model access

A session receives a filtered agent directory and a socket to a separate model service. The service uses the session’s network, handles profile authentication and enforces [model access](docs/PERMISSIONS.md#model-access). Code in the worker can spend tokens on approved models, read the session’s instructions and access its mounted files. Both extension code and child processes share this authority. Use distinct container sessions when permissions need to differ.

Changing the loaded resources may wait for a busy session to restart. Verify Stop first for immediate revocation. An existing copy of a file in a workspace, installed tool, linked folder or conversation remains available. Keep model secrets out of those locations, custom instructions and application logs.

## Agent communication and side chats

Pico tools start disabled and custom instructions start empty. Enabling a tool gives the agent and code running in its session the ability to request that action. **Allow** can change settings without further approval. Model changes can send future prompts to a different provider. Template edits can influence future workers. Network changes or container replacement may expand access or stop background work. Start with **Ask** for sensitive actions.

Use separate profiles for separate trust boundaries. Treat agent messages and tool output as untrusted input. Read access shares visible user and assistant text on the current branch. Messages sent to another agent can trigger work and provider charges. Check group membership before enabling a group rule. Pico signs group membership and Pico permissions together. A profile copied to a different machine requires fresh authorization.

An optional [group workspace](docs/COLLABORATION.md#shared-group-workspace) lets approved containers exchange files even when agent messaging is off. Writers can change files that other sessions read or run. Check the new member default before adding sessions. Revoking a mount leaves existing copies of shared data intact.

**Allow agent steering** is off by default and requires **Communicate**. Enabling it lets a sender redirect work during a run. Keep it off for agents that only need to send reports. Messages stay attributed to the sender, including when you change their timing. Pico checks access again before handing a queued message to pi. Review both sessions’ current permissions before approving a held message.

**Diagnostics** displays activity locally. In **Ask** or **Work**, the selected model receives recent visible parent messages, tool arguments, output, side history and activity. Permitted file and search results can also reach the provider. Keep secrets outside shared projects.

Work can change files and run commands in the shared session container. By default, pico asks for confirmation before changes. A shell command can use everything available to that container. Review commands carefully. A [private copy](docs/SESSIONS.md#project-access-and-work) provides separate working files with shell commands disabled. Cancelling leaves completed operations intact. Protect side history, private copies and activity logs when sharing profiles.

## Container templates and installed software

Review the package names in a template before building it. Pico generates a Containerfile from validated package lists in a fresh build directory. Builds can use public package registries outside session network rules. They receive no profile credentials, session files or folder grants. Importing JSON alone starts no build. Package names can expose private project information to a registry, and installed packages can run code.

Each template session has a persistent home under `/pico/tools`. Its files can include credentials, configuration, executable programs and shell startup files. Treat the folder as sensitive when moving or sharing profiles. Recreating the container keeps these files. APT restore uses the running worker’s own user and network permissions, including its LAN or VPN rules.

## Extension installation

Pico runs pi’s extension manager in a temporary container with the profile’s agent directory writable. The normal model credential directory is hidden for installs. Configuration, including custom model files and package manager commands, can still contain secrets. Install only trusted extensions. Host fallback requires explicitly enabling host sessions and has the host user’s privileges.

The default manager uses pnpm with lifecycle scripts and pnpm hooks disabled. Custom commands configured in pi can change this behavior. An extension that needs a build should ship compiled files. Session templates can install additional software, including npm, with its own dependency risks.

## Pi updates

Installing a new pi version always requires Podman, even in host mode. Pico checks version metadata on the desktop. The installer uses its own network connection, outside any session VPN or LAN restrictions. Pico mounts the native pnpm executable read-only alongside a fresh writable staging folder. Update workers drop all capabilities, disable package scripts and run with limits of 2 CPUs, 1 GiB of memory and 128 processes. It does not share session files, profile credentials, proxy environment variables or host npm configuration.

Pico checks the staged files, package identity and CLI path, then runs the CLI version check in a second container with networking disabled and the installation mounted read-only. These checks detect incomplete or unexpected installs. They cannot establish that the published code is trustworthy. The selected pi release can later run on the desktop, including during provider sign-in.

## Distribution

Install from a trusted source and check the release checksum. The AppImage bundles the pi seed and pnpm separately from Electron’s production dependencies. Maintainers should review all three dependency scopes as described in the [release checklist](docs/RELEASE.md).

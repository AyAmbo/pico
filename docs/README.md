# pico guides

[pico home](../README.md) · [Screenshot gallery](GALLERY.md) · [FAQ](FAQ.md) · [Release history](../CHANGELOG.md)

## Start here

- [Set up pico](GETTING_STARTED.md) and [connect a cloud or local model](PROVIDERS.md).
- [Open a project](PERMISSIONS.md#share-a-folder) and choose what the agent can read or change.
- [Choose themes, fonts and shortcuts](WORKSPACE.md#appearance-and-commands).
- [Move a profile](GETTING_STARTED.md#move-a-profile) or [update pico and pi](GETTING_STARTED.md#updates).

## Work with agents

| I want to… | Where to go |
| --- | --- |
| Switch between chat and terminal during a task | [Chat and terminal](SESSIONS.md#chat-and-terminal) · [Keyboard shortcuts](SESSIONS.md#keyboard-shortcuts) |
| Edit the instructions pi follows and inspect the last run | [System instructions](SESSIONS.md#system-instructions) |
| Give a session or temporary worker a task and review its report | [Delegate a task](COLLABORATION.md#delegate-a-task) |
| Choose which models a session and its subagents can use | [Model access](PERMISSIONS.md#model-access) |
| Open a file from chat, review changes or stash a draft | [Workspace review and drafts](WORKSPACE.md) |
| Inspect a screenshot, trim a conversation or compare models | [Sessions and metrics](SESSIONS.md) |
| Check a long-running job without interrupting it | [Side chat and diagnostics](SESSIONS.md#side-chat) |
| Import, edit or group skills for one session or a profile | [Skill library](PERMISSIONS.md#import-and-manage-skills) |
| Install my own extension or limit its tools | [Extensions](PERMISSIONS.md#extensions) · [Permission defaults](PERMISSIONS.md#choose-tool-permissions) |
| Connect an MCP server and keep it across restarts | [MCP setup, access and recovery](MCP.md) |
| Group sessions and let agents talk to each other | [Session groups](COLLABORATION.md) · [Messaging](COLLABORATION.md#messaging) |
| Give a group a shared folder in the profile | [Shared group workspace](COLLABORATION.md#shared-group-workspace) |
| Let an agent request a change to pico | [Pico permissions](COLLABORATION.md#pico-permissions) |

## Run containers

- [Choose or create a template](CONTAINERS.md#choose-a-container-template), [install packages](CONTAINERS.md#install-software-inside-a-session) and [keep tools across container changes](CONTAINERS.md#keep-tools-across-container-changes).
- [Forward a port](NETWORKING.md#preview-a-container-website), [limit network access](NETWORKING.md) or [reach a local model through a VPN](NETWORKING.md#use-a-local-model-with-wireguard).
- [Connect multiple WireGuard networks](NETWORKING.md#connect-multiple-wireguard-networks) and [test the connection](NETWORKING.md#test-a-wireguard-connection).
- [Watch resource use](CONTAINERS.md#manage-containers-across-profiles) and [keep background jobs running](CONTAINERS.md#background-jobs).

## Troubleshooting and development

- [Frequently asked questions](FAQ.md) · [Window recovery](FAQ.md#window-recovery) · [Session recovery](FAQ.md#session-recovery)
- [Security and private reporting](../SECURITY.md) · [Architecture](DESIGN.md) · [Build and test](BUILD.md) · [Desktop tests](TESTING.md) · [Regression checklist](REGRESSIONS.md) · [Release checklist](RELEASE.md)

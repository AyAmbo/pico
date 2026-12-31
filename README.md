# <img src="assets/icon.svg" width="36" height="36" alt=""> pico

**A portable Linux desktop app for the [pi coding agent](https://pi.dev).**

**Beta** · Linux x86_64 · Tested on Debian 13 with Podman 5.4.2

Start a task in Markdown chat, press **Ctrl+J** to switch to pi’s terminal mid-run, or open a [side chat](docs/SESSIONS.md#side-chat) to ask about the project or run a separate task.

Each session gets its own Podman container and workspace by default. You choose which project folders, tools and networks the agent can use.

[Get started](docs/GETTING_STARTED.md) · [Screenshots](docs/GALLERY.md) · [Guides](docs/README.md) · [FAQ](docs/FAQ.md) · [Release history](CHANGELOG.md)

![pico running the tests for a trail planner and suggesting missing CSV test cases](docs/screenshots/chat.png)

## Try pico

1. Install [Podman](https://podman.io). Get the **AppImage** and its **.sha256** file from [GitHub Releases](https://github.com/AyAmbo/pico/releases) when available, or **[build them from source](docs/BUILD.md)**. Put both in a writable folder.
2. [Verify and run the AppImage](docs/GETTING_STARTED.md#run-the-appimage). Add an API key, sign in or connect a local model under **Settings → Providers & models**.
3. Choose **New session**. Under **Access**, share a disposable sample folder read-only. Files the agent reads may be sent to your model provider. Try asking *“Where are the tests, and how do I run them?”*

The first container build needs internet access. By default, pico keeps your profiles, settings and sessions in `pico-data/` beside the AppImage.

[T3 Code](https://github.com/pingdotgg/t3code) inspired pico.

pico was developed with assistance from AI coding agents.

[AyAmbo/pico](https://github.com/AyAmbo/pico/) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [MIT license](LICENSE)

<p align="center">
  <img src="assets/icon.svg" width="96" height="96" alt="pico logo">
</p>

<h1 align="center">pico</h1>

<p align="center">
  <b>A portable desktop home for the <a href="https://pi.dev">pi coding agent</a>.</b><br>
  Markdown chat and the original pi terminal · Podman by default · portable profiles · tool permissions
</p>

<p align="center">
  <img src="docs/screenshots/chat.png" alt="pico chat view" width="900"><br>
  <sub>Edit a prompt, compare replies, and switch between branches without losing the original conversation.</sub>
</p>

---

## What you can do

- **Move a profile between computers.** Each profile keeps its own provider settings, credentials, extensions, sessions and workspaces. Close pico before moving the folder. Approve local access again on the destination computer.
- **Switch between chat and terminal.** Use **Ctrl+J** even while pi is writing or running a tool. Each view keeps its own draft. Both views share the same running conversation, queue and approvals.
- **Control agent access.** Set defaults per profile and override them in a session. Choose which tools can run, grant folders read-only or read-write, and restrict network access with LAN rules or WireGuard.
- **Reuse a software setup.** Start with a built-in container template or build your own. Keep installed tools private to each session.
- **Keep track of work.** Pin, search and archive sessions. Inspect running containers and compare token usage, response speed and estimated costs.
- **Manage pi and extensions.** Install a local extension, update pi, or switch back to another installed version.

## Screenshots

These views use a mock model, sample metrics and disposable profiles. Local paths and storage identifiers use demo labels.

<table>
<tr>
<td width="50%"><img src="docs/screenshots/chat-light.png" alt="Light theme"><br><sub><b>Light theme.</b> Adjust the background from white to light grey.</sub></td>
<td width="50%"><img src="docs/screenshots/sidebar-states.png" alt="Session states"><br><sub><b>Session list.</b> Find pinned, active, interrupted and archived sessions.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/approval.png" alt="Tool approval"><br><sub><b>Approvals.</b> Tools set to <i>Ask</i> pause the agent with an inline approval card — allow once, for the session, or deny.</sub></td>
<td><img src="docs/screenshots/terminal.png" alt="Terminal view"><br><sub><b>Terminal view.</b> The original pi interface follows the live conversation. Switch back to Chat at any time.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/permissions.png" alt="Permissions"><br><sub><b>Permissions.</b> Built-in tools, extensions and the tools/commands they provide, skills and prompt templates. Overridden rows are highlighted and can be reset.</sub></td>
<td><img src="docs/screenshots/access.png" alt="Folder access"><br><sub><b>Folder access.</b> Grant read-only or read-write access and revoke it while a session is open.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/container.png" alt="Container settings"><br><sub><b>Containers.</b> Check resources, switch templates and manage forwarded ports in a LAN-only session.</sub></td>
<td><img src="docs/screenshots/files.png" alt="Workspace files"><br><sub><b>Workspace.</b> Browse, preview, add and remove files in the session's virtual file system and granted folders.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/metrics.png" alt="Metrics"><br><sub><b>Metrics.</b> Daily token and cost breakdowns, cache hit rates, latency and speed, plus model and session usage.</sub></td>
<td><img src="docs/screenshots/chat-tools.png" alt="Tool calls"><br><sub><b>Tool calls & per-answer metrics.</b> Expand tool calls and compare token counts, time to first token and output speed.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/models.png" alt="Full model comparison"><br><sub><b>Models.</b> Compare all nine columns across the full width of the session.</sub></td>
<td><img src="docs/screenshots/models-narrow.png" alt="Compact model metrics"><br><sub><b>Compact view.</b> Narrow panels show labeled values for each model.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/extensions.png" alt="Extensions"><br><sub><b>Extensions.</b> Install pi packages from npm, Git or a folder and manage them per profile.</sub></td>
<td><img src="docs/screenshots/slash-menu.png" alt="Slash commands"><br><sub><b>Slash commands.</b> pi's built-in commands plus every extension command, prompt template and skill, with autocomplete.</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/settings-light.png" alt="Appearance settings"><br><sub><b>Appearance.</b> Light/dark/system, background shade, interface size and chat text size.</sub></td>
<td><img src="docs/screenshots/profiles.png" alt="Profiles"><br><sub><b>Profiles.</b> Plain folders — create, duplicate, import, or just move them in and out of <code>pico-data/profiles</code>.</sub></td>
</tr>
</table>

## Requirements

- Linux x86_64 (the AppImage bundles Electron and a pinned pi release).
- [Podman](https://podman.io) for container sessions and downloading pi updates. Rootless Podman is recommended. Review [host mode](#security-notes) before enabling it.
- Internet access for the initial container image build (based on `node:22-bookworm-slim`) and for online updates.
- A model provider: an API key, a subscription sign-in (via pi's own login flow) or any
  OpenAI/Anthropic-compatible endpoint on your LAN (`models.json` editor in *Settings → Providers*).

## Getting started

Place the Linux AppImage and its checksum in a writable folder. You can also [build both from source](#building-from-source).

```bash
sha256sum -c pico-0.1.14-x86_64.AppImage.sha256
chmod +x pico-0.1.14-x86_64.AppImage
./pico-0.1.14-x86_64.AppImage
```

On first start pico creates `pico-data/` next to the AppImage, installs its bundled pi into
`pico-data/runtime/` and creates a *Default* profile. The welcome screen shows a short checklist
(podman, pi, a model provider, the container image). Press **New session** and start typing.

> If the AppImage's folder is not writable, pico asks where to keep its data (any folder, or
> `~/.local/share/pico`) and remembers the choice. Set `PICO_DATA_DIR` to use any other location.

## Updating pi

Choose **Settings → pi runtime → Update pi**. Pico downloads the new version in a temporary Podman container and tests it offline before switching. The download uses its own connection, independent of session VPNs and LAN restrictions. The first update may need to build the pico container image.

Running sessions keep their version until you restart them. If installation fails, your current version stays active. Use **Installed versions → Use this version** to switch back. Bundled startup and switching between installed versions work offline without Podman.

## Working with sessions

- To keep a background job running, set **Container → Idle stop (min)** to `0`. The default is 30 minutes. A background shell process can outlive a pi turn and still be stopped by the idle timer. Keep pico open and the profile active.
- Use `/model provider/model-id` to choose a specific provider. If several models match, pico opens the picker. Confirm the provider before sending.
- Export JSONL for the original transcript or HTML for reading. Exports replace the destination only after a complete copy. Forking and trimming require a valid transcript up to 512 MiB. A fork copies workspace files and attachments, so allow space for both.
- **Metrics → Models** compares answers, speed, token use, cache hits, cost and estimated time to first token (TTFT). Narrow panels group the same measurements below each model. Network and queue delays affect read speed estimates.
- Click an image in a message or tool result to enlarge it. Use the wheel or zoom controls to scale it, and drag to inspect another area.
- Chat uploads are saved at their original resolution. Pi gets a file path alongside the inline attachment, so tools can inspect or crop the original.
- The context meter follows completed messages and tool results during a run. Edits to `models.json` prompt active sessions to restart pi so the new model limits take effect.
- **Delete from here** on a prompt or answer removes that message and its descendants in the current session, including tool calls and results. Independent branches, workspace files, original uploads and previously recorded usage are kept.

### Recover a black or frozen window

pico automatically reopens a crashed window and reconnects to the active session. If the window crashes again within a minute, pico opens the home screen. A persistent freeze brings up a **Reopen window** prompt.

If the window stays black, press **Ctrl+Shift+R** in pico. If the shortcut doesn't respond, run the same AppImage again from its folder while pico is still running.

```bash
./pico-0.1.14-x86_64.AppImage --recover-window
```

Both actions replace the window while agents and containers continue running. Pico restores saved chat history and keeps a copy of draft text in memory. You may need to reattach unsent images or reenter unsaved settings. Closing pico normally ends the app and can interrupt running work.

For recurring display failures, check the `[window]` lines in `pico-data/logs/pico.log` around the time of the failure. Once your agents finish, you can quit and launch the AppImage with `--disable-gpu` to test software rendering.

### Reopen a session after a branch error

Open the existing session in the updated AppImage. Pico tracks extension commands such as `/perma on` across chat, terminal and restarts, even before your first prompt.

If an extension cancels a branch switch or a saved entry is missing, **Retry** tries the saved position again. **Open latest branch** opens the last recorded position after confirmation. It keeps all branches and sends no prompt. Check the conversation before continuing.

Older retries could leave permanent context off. Check `/perma status`. To return to an earlier saved state, enter `/tree`, turn on **Show extension states** and select the intended `pi-permanent-context/state-v1 · On` entry. This moves the conversation back to that point. Extensions may update their files when you switch branches.

### Use a local model with WireGuard

In the session’s **Container** tab, choose **WireGuard** and import a full-tunnel client `.conf` with one peer and no hooks.
By default all traffic goes through the VPN. To reach a local model, choose the exception that fits your setup.

- **On this computer**, add `1234` under **Direct host ports (TCP)** for a provider at `http://host.containers.internal:1234/v1`. Use the port your server listens on. This gives the session direct TCP access to that port.
- **On another LAN device**, enable **Allow direct LAN access** and use the server’s local IP. An empty subnet list uses detected private networks. Enter a CIDR such as `192.168.1.50/32` to allow a single device.

Set profile defaults in **Settings → Containers**. DNS stays on the VPN, including when a resolver shares a subnet with a local device. If the file omits DNS, pico uses `1.1.1.1` through the tunnel. The host resolves the VPN endpoint at startup.

WireGuard needs Linux kernel support. Use a distinct client configuration for each simultaneous session. Imported files contain private keys and travel with the profile.

### Choose a container template

New container sessions use **Standard** by default. It includes Python 3, pip, a virtual environment, Pillow, ImageMagick (`identify` and `convert`), `file`, Poppler PDF tools and Tesseract OCR. For example, an agent can inspect a screenshot with `identify input.png` and crop it with `convert input.png -crop 640x480+40+80 +repage detail.png`.

- Open **Settings → Container templates** to change the profile default. **Minimal** has the original base tools. **Developer** adds compilers and build tools to Standard, **Multimedia** adds FFmpeg and **Data science** adds NumPy, pandas, SciPy and Matplotlib.
- Use the arrow beside **New session → New from template…** for a one-off choice. Sessions keep their saved recipe when you edit or delete a template. Choose a newer version in the session’s **Container** tab when ready.
- To make your own, duplicate a template, add Debian, Python or npm packages and choose **Build**. Examples include `tree`, `requests==2.32.5` and `prettier`. Python template packages require wheels and npm install scripts are disabled. Export or import the recipe as JSON.

Podman caches each distinct build on the current computer. Built-ins build on first use. A build can download packages **outside session VPN and LAN rules**. It receives no session files or credentials. Only build packages you trust. After moving a profile, use **Container → Saved recipe → Build saved version** for a missing custom image. A saved recipe pins your package choices. Unversioned packages can change when built again.

<p align="center">
  <img src="docs/screenshots/templates.png" width="900" alt="Profile container templates and their build status"><br>
  <sub>Choose a default or duplicate a built-in template and add your own packages.</sub>
</p>

### Keep tools across container changes

**Existing sessions keep their original container setup until you opt in.** To migrate one, first open **Container → Installed software** and check any extra APT packages you want to restore. Copy other important files to `/workspace` and finish background jobs before you apply a template. A replacement discards the old container’s writable system layer.

A template session keeps its home in `/pico/tools`. Use `python3 -m pip install …` in Standard’s active virtual environment, `npm install -g …` for command-line packages, and `~/.local/bin` for standalone executables. These files stay with the session even if Podman replaces the container. A fork starts with its own tools directory. Keep project dependencies in the workspace.

**Installed software** shows detected additions and disk usage. **Clear cache** removes the session’s download and application cache. **Save to template** opens a list of package names for review. It does not copy files, secrets or package sources. Review private names before building against a public registry.

<p align="center">
  <img src="docs/screenshots/software.png" width="900" alt="Installed software and the session template selector"><br>
  <sub>Review a new version, choose packages to restore and clear the session cache.</sub>
</p>

### Install software inside a session

With shell access and root inside the container (the usual rootless Podman setup), the agent can run
`apt-get update && apt-get install -y tree`. Package downloads follow the same rules as every other connection.

- **WireGuard** routes public repositories through the tunnel.
- **LAN only** can use a mirror on your LAN or local packages such as `apt-get install ./tool.deb` with their dependencies available.
- **LAN + allowlist** can reach the bundled Debian repositories if you add `deb.debian.org` under **Allowed hosts**. This allows HTTP and HTTPS to the resolved addresses for the entire session. Pico adds no automatic exceptions for APT.

Pico checks the remembered APT list after replacement and installs missing packages using the session’s own permissions and network. If the repository is unavailable, the session can still start. Fix the source or connection and choose **Retry restore**. Packages from local `.deb` files need a reachable package source for automatic restore.

An ordinary stop, model context edit or managed pi version switch preserves a template container. New mounts, network changes, removing resource limits and a different base image can require replacement. APT packages you leave unchecked may be lost.

### Manage containers across profiles

Open **Containers** in the sidebar to see the containers owned by this pico data folder. The overview
shows running, paused and stopped containers with their sessions, CPU, memory, processes, disk I/O,
listening TCP ports, host forwards and receive/send rates. Network rates are measured between refreshes and
include local preview traffic. Choose **Stop** to end a container or **Delete** to remove its writable
filesystem. Pico keeps the associated session, workspace and settings. For restricted sessions, the session
and its network helper share one entry and are stopped or deleted together.

<p align="center">
  <img src="docs/screenshots/containers.png" width="900" alt="Containers across profiles"><br>
  <sub>Check resource usage, jump to a session, or stop a worker from the container overview.</sub>
</p>

### Preview a container website

In a session’s **Container** tab, open **Port forwarding**. Enter the port used by the web server,
such as `3000` or `5173`, then choose **Add forward**. Open the
`127.0.0.1` link in your browser. The local port can be left blank to pick a free port, or set
explicitly to keep the same URL across restarts.

Adding or removing a forward takes effect while the container is running. Forwarding listens on
localhost and is saved with the session. Leaving the local port blank can give you a new URL the
next time the container starts.

## How it works

```
pico (Electron main)                                     session container (podman)
 ├─ SessionController ── podman exec -i ───────────────▶  one pi SDK session
 │    ├─ Chat      ◀─────────────────────────────────▶  commands and streamed events
 │    └─ Terminal  ◀─────────────────────────────────▶  pi InteractiveMode
 ├─ pico-bridge (pi extension, loaded into every pi) ◀──  permissions · approvals · inventory · metrics
 ├─ policy files (read-only mount)                        /workspace       ← session workspace
 ├─ transcript tailer                                     /grants/<name>   ← granted folders (ro/rw)
 └─ podman image + network rules                          /pico/{agent,session,state,runtime,policy}
```

- A default session runs pi, tools, `!` commands and extensions inside its container.
- One pi process owns each running session. Changing views keeps the same branch, extension state,
  queued prompts and active tool calls. The session file is used for history and startup recovery.
- The bundled `pico-bridge` extension enforces tool permissions and path rules on every tool call
  (changes apply instantly), reports what each extension provides, records per-answer metrics and
  publishes the active transcript/branch.
- In LAN and WireGuard modes, a read-only helper configures a private network namespace before the
  session joins it. If setup fails, pico keeps the session stopped. In LAN modes, pico resolves model
  and allowlisted hosts ahead of time. You can enable DNS separately for other lookups.

### Data layout

```
pico-data/
├── app.json                  window, theme, active profile
├── runtime/pi/<version>/     managed pi versions for updates and rollback
├── profiles/<name>/          ← move this folder to export/import a profile
│   ├── profile.json
│   ├── agent/                pi's agent dir: settings.json, auth.json, models.json, packages, skills…
│   ├── policy.json           default permissions & folder grants
│   ├── container.json        default container settings
│   ├── templates.json        custom recipes and profile default
│   ├── wireguard/            imported WireGuard configurations (private keys)
│   └── sessions/<id>/
│       ├── session.json      title, archive/pin state, per-session overrides
│       ├── pi/*.jsonl        pi transcripts
│       ├── attachments/      original uploaded images
│       ├── tools/            persistent user tools and caches for template sessions
│       └── workspace/        the session's virtual file system (/workspace)
├── electron/                 Chromium profile (cache, local storage)
└── logs/
```

See [the architecture guide](docs/DESIGN.md) for the session lifecycle, permission checks and storage model.

## Chat ↔ terminal parity

Click **Chat** or **Terminal**, or press **Ctrl+J**. You can start a prompt in one view, switch while
the answer streams and steer the same turn from the other view. Approvals and standard extension
dialogs remain available in either view. If an extension opens a custom terminal screen, choose
**Show terminal** to interact with it. Switching views never requires a sync command.

The embedded terminal uses pi’s interactive SDK with xterm. External programs that need their own
operating-system terminal, such as a separate full-screen editor, can behave differently here.

| In the terminal | In pico's chat |
|---|---|
| Prompts, multi-line, images | Composer with paste / drag & drop of images and files |
| Steering while running, follow-ups | <kbd>Enter</kbd> steers, <kbd>Alt+Enter</kbd> queues a follow-up |
| <kbd>Esc</kbd> to interrupt | <kbd>Esc</kbd> or the stop button (queued text returns to the composer) |
| `!cmd` / `!!cmd` | Same syntax, streamed output |
| `@file` | `@` file completion over the workspace and granted folders |
| Extension commands, prompt templates, `/skill:…` | Autocompleted from pi, run natively |
| `/model`, `/thinking`, <kbd>Ctrl+P</kbd>, <kbd>Shift+Tab</kbd> | Model & thinking picker, same shortcuts |
| `/tree`, double <kbd>Esc</kbd>, `/fork`, `/clone` | Tree dialog, inline edit with branch switcher, fork & clone |
| `/compact`, `/reload`, `/export`, `/import`, `/copy`, `/name`, `/session`, `/new`, `/resume`, `/hotkeys`, `/changelog`, `/quit` | Native |
| `/login`, `/logout`, `/settings` | Settings → Providers (API keys natively, OAuth via pi's login flow) |
| Extension dialogs, notifications, status, widgets | Native cards, toasts, status bar and widget strips |
| `/mcp`, `/llama`, `/share`, `/bug`, `/trust`, `/scoped-models`, custom TUI components | Built-in terminal commands open Terminal. Custom extension screens offer **Show terminal**. |

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| <kbd>Ctrl+N</kbd> | New session |
| <kbd>Ctrl+K</kbd> | Search sessions |
| <kbd>Ctrl+B</kbd> | Toggle the sidebar |
| <kbd>Ctrl+J</kbd> | Toggle chat / terminal |
| <kbd>Ctrl+,</kbd> | Settings |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Zoom |
| <kbd>Esc</kbd> | Interrupt the agent |

## Building from source

Use Linux x86_64, Node.js 22.22.3 or a compatible current LTS, npm, Python 3 and a C++ build toolchain. Podman, slirp4netns and WireGuard kernel support are needed for the integration tests. Electron tests need a graphical session or Xvfb.

```bash
npm ci
npm run check              # TypeScript, formatting, unit tests and build
npm run seed:pi            # install the locked pi seed for development
npm run dev                # use ./pico-data in the checkout
```

`npm run dist` creates the AppImage and SHA-256 file in `dist/`. Fresh installations start with pi 1.11.0. Existing data folders keep their selected pi version until you change it in Settings.

### Run the tests

```bash
npm run test:integration
npm run e2e -- --list
```

Podman tests build the base and Standard images if missing. Allow time and network access for the first build. After building and seeding, run the Electron tests against the included mock provider. Choose an IPv4 address on a trusted network that your containers can reach. The mock server has no authentication. These commands start it for the duration of a subshell.

```bash
(
  set -e
  export MOCK_BIND="$(ip -4 route get 192.0.2.1 | awk '{for (i=1;i<=NF;i++) if ($i=="src") print $(i+1)}')"
  test -n "$MOCK_BIND"
  export MOCK_URL="http://$MOCK_BIND:18080/v1"
  node tools/mock-llm/server.mjs 18080 &
  mock_pid=$!
  trap 'kill "$mock_pid" || true' EXIT
  curl -fsS --retry 5 --retry-connrefused "$MOCK_URL/models" >/dev/null
  # With rootless Podman and pasta, the host's LAN address can belong to
  # the container too. Use Podman's host address for the container requests.
  if [ "$(podman info --format '{{.Host.Security.Rootless}}')" = true ]; then
    export MOCK_URL="http://host.containers.internal:18080/v1"
  fi
  xvfb-run -a npm run e2e
)
```

The tests use disposable profiles. See [release checks](docs/RELEASE.md) for the full UI tour, packaged smoke test, dependency audits and screenshot review.

## Install a local extension

Go to **Extensions → Install from folder…** and choose the extension’s folder. You can also paste
an absolute folder path into **Package source** and click **Install**. Pico copies the folder into the
active profile without its Git metadata or `node_modules`. After editing your source, install from
the same folder again. To load it in a running session, choose **⋯ → Restart pi** in that session.

## Extension permissions

Pico loads enabled extensions, skills and prompt templates from the active profile. Pi’s file tools
can read enabled skill and template files, including supporting files in dedicated skill folders.
For `pi-subagents`, they can also read that session’s `subagent-artifacts` directory. The extension
writes its own results there, and file tools still follow the configured Allow, Ask or Off decision.
Other extensions can return content directly or store files in the session workspace under its
normal file permissions.

Extensions run as code inside the session. A subagent started by an extension shares the session’s
container mounts and network policy. Its tool list and interactive features depend on the extension.
Use Terminal for extension commands that require a custom terminal interface.

## Security notes

- **Container sessions** use Podman mounts and network rules. Tool permissions add checks for pi commands. A shell or extension can use other interfaces within the container. Run only trusted extensions and choose the narrowest folder grants you need.
- **Credentials** are available to pi for provider access and token refresh. Other code in that container may also read them. Treat profile folders, WireGuard files, exports and chat attachments as private.
- **Host mode** is off by default. Enabling it in **Settings → Sessions** allows sessions, shell commands and extensions to run directly on the desktop. If Podman is unavailable, extension operations and other profile tools may also run on the host. Turning the setting off leaves existing drivers running. Stop them explicitly.
- **Local approvals** use a machine-local key outside the portable folder. Imported host sessions and folder grants require approval on this computer.
- **Revoking access** interrupts active work. A failed container stop leaves access unconfirmed. Use **Stop** again and verify the worker has stopped before continuing. Deleting a profile or session requires successful container cleanup.

See [security reporting and trust boundaries](SECURITY.md) for more detail.

## License

pico is licensed under the [MIT License](LICENSE). Third-party software retains its own licenses. The AppImage includes Electron and Chromium notices and `resources/THIRD_PARTY_NOTICES.txt`.

# Containers and installed software

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

Each new session runs in its own Podman container by default. Keep project files in `/workspace` or a [linked folder](PERMISSIONS.md#share-a-folder). Replacing a container can discard files elsewhere in its writable system layer.

Edit CPU and memory limits under **Settings → Containers** or in a session’s **Container** tab. Select **Apply** to commit each value. Changing a limit can reuse the container. Removing one or upgrading an older container can require replacement. When prompted, choose **Keep container** to back up files before you proceed.

To save a file from a stopped container after choosing **Keep container**, open a terminal under the account that runs pico. Use `podman ps -a` to identify the right container. For example, replace `CONTAINER_ID` and the paths below to copy a report to a new local file.

```bash
podman cp CONTAINER_ID:/var/tmp/report.txt ./saved-report.txt
```

Verify the copy before retrying the change.

## Manage containers across profiles

Open **Containers** in the sidebar to see the containers owned by this pico data folder. The overview
shows running, paused and stopped containers with their sessions, CPU, memory, processes, disk I/O,
listening TCP ports, host forwards and receive/send rates. Network rates are measured between refreshes and
include local preview traffic. Choose **Stop** to end a container or **Delete** to remove its writable
filesystem. Pico keeps the associated session, workspace and settings. For restricted sessions, the session
and its network helper share one entry. If their states differ, inspect the helper status and choose **Stop** to stop both. A failed move to Trash can leave a stopped container ready to use again.

## Automatic cleanup

Open **Settings → Sessions → Automatic cleanup**. Both switches start off. Choose an interval for either rule and select **Save cleanup settings**. Each profile has its own choices, stored in this installation’s `app.json`.

- **Archive inactive sessions** moves stopped sessions to **Archived** after 42 hours by default. To bring one back, open its menu and choose **Unarchive**.
- **Delete stopped containers** removes a container once both the session and its stopped container have been inactive for 14 days by default. The rule also applies to unarchived sessions. Archiving leaves the timer unchanged.

Pico checks when you save, shortly after activating a profile and every 15 minutes while it stays active. Browsing a session leaves its inactivity timers unchanged. Finishing work, renaming, unpinning or unarchiving it counts as activity. Timestamps from earlier versions are preserved.

**Pin to top** protects a session from both rules. Pico skips open sessions, drafts, ongoing work and containers whose status it cannot verify. Unsent text and attachments, pending side questions and unsaved session file edits count as drafts while pico holds them. Save important work before quitting. After you leave an old session, it may qualify again at the next check. The separate [idle stop timer](#background-jobs) controls when a running container stops.

**Already eligible containers can be removed as soon as you confirm.** Save important files in `/workspace` or linked folders first. The next launch recreates the container with its saved configuration. History, settings and persistent tools stay. Files and programs stored only in the container are lost. [Keep tools across container changes](#keep-tools-across-container-changes) explains what to save.

## Background jobs

To keep a background job running, set **Container → Idle stop (min)** to `0`. The default is 30 minutes. A background shell process can outlive a pi turn and still be stopped by the idle timer. Keep pico open and the profile active.

For a temporary exception, review [idle holds](COLLABORATION.md#pico-permissions). Use [Side chat](SESSIONS.md#side-chat) to check a job without sending a message to the main agent.

## Choose a container template

New container sessions use **Standard** by default. It includes Python 3, pip, a virtual environment, Pillow, ImageMagick (`identify` and `convert`), `file`, Poppler PDF tools and Tesseract OCR. For example, an agent can inspect a screenshot with `identify input.png` and crop it with `convert input.png -crop 640x480+40+80 +repage detail.png`.

- Open **Settings → Container templates** to change the profile default. **Minimal** has the original base tools. **Developer** adds compilers and build tools to Standard. **Multimedia** adds FFmpeg and **Data science** adds NumPy, pandas, SciPy and Matplotlib.
- Use the arrow beside **New session → New from template…** for a one-off choice. Sessions keep their saved recipe when you edit or delete a template. Choose a newer version in the session’s **Container** tab when ready.
- To make your own, duplicate a template, add Debian, Python or npm packages and choose **Build**. Examples include `tree`, `requests==2.32.5` and `prettier`. Python template packages require wheels and npm install scripts are disabled. Export or import the recipe as JSON.

Podman caches each distinct build on the current computer. Built-ins build on first use. A build can download packages **outside session VPN and LAN rules**. It receives no session files or credentials. Only build packages you trust. After moving a profile, use **Container → Saved recipe → Build saved version** for a missing custom image. A saved recipe pins your package choices. Unversioned packages can change when built again.

## Keep tools across container changes

**Switching to a new template is optional.** An upgraded system image can still require migrating a legacy container. Review the replacement prompt before you proceed. To migrate one, first open **Container → Installed software** and check any extra APT packages you want to restore. Copy other important files to `/workspace` and finish background jobs before you apply a template. A replacement discards the old container’s writable system layer.

A template session keeps its home in `/pico/tools`. Use `python3 -m pip install …` in Standard’s active virtual environment, `pnpm add -g …` for command-line packages, and `~/.local/bin` for standalone executables. These files stay with the session even if Podman replaces the container. A fork starts with its own tools directory. Keep project dependencies in the workspace.

New images include Node.js and pnpm. The **npm packages** field still uses npm registry names. If a project requires the exact npm CLI or `npx`, add `npm` to that field in a copy of the template and build it. This opts the template into npm’s own dependencies. Keep existing project lockfiles and use the package manager the project specifies. Older images can retain their original tools until replaced.

**Installed software** shows detected additions and disk usage. **Clear cache** removes the session’s download and application cache. **Save to template** opens a list of package names for review. It does not copy files, secrets or package sources. Review private names before building against a public registry.

## Install software inside a session

With shell access and root inside the container (the usual rootless Podman setup), the agent can run
`apt-get update && apt-get install -y tree`. Package downloads follow the same rules as every other connection.

- **WireGuard** routes public repositories through the tunnel.
- **LAN only** can use a mirror on your LAN or local packages such as `apt-get install ./tool.deb` with their dependencies available.
- **LAN + allowlist** can reach the bundled Debian repositories if you add `deb.debian.org` under **Allowed hosts**. This allows HTTP and HTTPS to the resolved addresses for the entire session. Pico adds no automatic exceptions for APT.

Pico checks the remembered APT list after replacement and installs missing packages using the session’s own permissions and network. If the repository is unavailable, the session can still start. Fix the source or connection and choose **Retry restore**. Packages from local `.deb` files need a reachable package source for automatic restore.

An ordinary stop, model context edit or managed pi version switch preserves a template container. New mounts, network changes, removing resource limits and a different base image can require replacement. APT packages you leave unchecked may be lost.

See [templates and installed software](GALLERY.md#containers) or [configure networking and port forwarding](NETWORKING.md).

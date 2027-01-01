# Frequently asked questions

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md)

[Setup and updates](#setup-and-updates) · [Running tasks](#running-tasks) · [Laptop sleep](#laptop-sleep) · [Window recovery](#window-recovery) · [Session recovery](#session-recovery)

## Setup and updates

### The AppImage reports a FUSE error

If startup mentions `libfuse.so.2`, install the FUSE 2 compatibility library. On [Debian 13](https://packages.debian.org/trixie/libfuse2t64) and [Ubuntu 24.04](https://docs.appimage.org/user-guide/troubleshooting/fuse.html), run `sudo apt install libfuse2t64`. Older distributions may call it `libfuse2`. Keep FUSE 3 installed.

If you cannot install packages or use FUSE, [verify the download](GETTING_STARTED.md#run-the-appimage), then run the following in the AppImage folder.

```bash
./pico-0.1.35-x86_64.AppImage --appimage-extract-and-run
```

This extracts the app into temporary storage on every launch. Allow extra startup time and free space. Run pico as your regular user.

Two identical AppImages using this fallback can share the same extracted files. Closing one can remove files the other still needs. For simultaneous copies, give each launch a separate temporary directory. Normal FUSE launches already have separate mounts.

```bash
(
  export TMPDIR
  TMPDIR="$(mktemp -d)" || exit 1
  ./pico-0.1.35-x86_64.AppImage --appimage-extract-and-run
  rmdir "$TMPDIR" 2>/dev/null || true
)
```

### Where are my settings and sessions?

By default they live in `pico-data/` beside the AppImage. See the [folder layout](GETTING_STARTED.md#data-layout) before moving or backing up profiles. Profiles can contain secrets.

### Do I need to update pi when I update pico?

You can update them independently. Existing data folders keep their selected pi version. [Update pi or switch back](GETTING_STARTED.md#updates) from **Settings → pi runtime**. Downloading a new version requires Podman.

### Why does my local model disappear when I enable WireGuard?

A full tunnel sends traffic through the VPN. Add a [direct host port or LAN exception](NETWORKING.md#use-a-local-model-with-wireguard) for the model server.

### Why do downloads hang with WireGuard?

If direct connections work but websites time out, open **Container → DNS settings → Test connection**. A DNS server can accept TCP connections yet ignore normal UDP lookups. [Check individual servers](NETWORKING.md#test-a-wireguard-connection) and choose an alternative through the VPN.

### Can I save GPU memory for a local model?

Turn off **Settings → Appearance → Hardware acceleration**. Let active work finish, quit pico and reopen it. The choice applies to every profile in this installation. It only changes how pico draws the window. Your model server keeps its own GPU settings. CPU usage may increase and the desktop can still use GPU memory to display the window.

For one launch, pass `--disable-gpu` to the AppImage. The command-line override leaves your saved preference unchanged.

### Why is the old context limit still showing?

When saving [provider settings](PROVIDERS.md#save-and-recover), select **Restart pi when each session is idle**. For external edits to `models.json`, restart pi when prompted after work finishes. During a run the meter updates as messages and tool results arrive.

## Running tasks

### Why couldn't pico pause my container?

If pico reports a missing cgroup, Podman started the container without a Linux control group. It needs one to freeze all the processes together. **The agent may still be working.** Check **Containers** and use **Stop** if you need to interrupt it.

Let any work you want to keep finish. Stop the affected container, then start pico from a normal desktop login and resume the session. On a headless machine, check that the user running pico has a working systemd user session. See [rootless tests](BUILD.md#run-the-tests) for the diagnostic commands.

### Why is the container status unknown?

If pico cannot check containers left by a previous launch, those containers may still have access to their files. Check that Podman works under your desktop account, then select **Retry** in the warning. Expand **View names** if only some stops failed. The retry leaves other sessions you have started alone.

For a stop that failed during use, select **Retry Stop** in the affected session. Confirm its state in [Containers](CONTAINERS.md#manage-containers-across-profiles) before continuing.

### Is my agent stuck?

Open **Side chat → Live activity**. Check the last output, elapsed time, retries and pending approvals. Choose **Diagnostics** to avoid another model request. A [side question](SESSIONS.md#side-chat) can queue behind a busy local model.

### Why did a background job stop?

Pico waits for agent turns, side questions, active shell commands and temporary idle holds before applying an idle restart. When you remove access, pico immediately asks pi to interrupt work. Treat previous grants as active until the stop succeeds. If the operation fails, retry **Stop pi & container**, check **Containers** for any running worker or network helper and verify the new permissions in **Access** before restarting. For detached processes, the [idle timer](CONTAINERS.md#background-jobs) can stop a container even when a background process is still running. Set it to `0` to disable it for that session and keep pico open.

### Why did an installed package disappear?

Changing mounts, networking or the base image can replace a container. [Keep tools in the session](CONTAINERS.md#keep-tools-across-container-changes), remember APT packages or add them to a template. Check the session network if a restore fails.

### How do I recover a missing MCP tool?

Open the session’s **Permissions → MCP**. Check that the server is enabled and the session has its required template. Choose **Start & check** if stopped, or **Test & reconnect** when pi is idle. Check the executable and its dependencies for local servers, or the URL, network and sign-in for remote ones.

If an older version already lost the configuration, add it once under **Settings → MCP** or import a saved copy. See [MCP setup and recovery](MCP.md).

### Can I remove a bad turn without forking?

Use **Delete from here** on the first message you want to remove. This removes all descendants, including tool calls, results and alternate answers. For example, deleting a prompt with two answers removes both answers and everything below them. Deleting just one answer leaves the other branch intact. It cannot undo edits to your files. [Read about images and history](SESSIONS.md#images-and-history).

## Laptop sleep

### Can I turn off the screen during a long turn?

Yes. Leave pico open. Under **Settings → Sessions → Keep awake during turns**, choose **When plugged in** (the default), **Also on battery** or **Off**. The first two ask the desktop to delay automatic sleep while pi works. Your display can still turn off and your screen can lock. The setting applies across sessions, including turns already running.

The request ends when the last active turn, side question or foreground command finishes, pauses or needs input. An idle container or a detached job alone does not keep the computer awake. The [container idle timer](CONTAINERS.md#background-jobs) is a separate setting.

### How do I work with the lid closed on Debian KDE?

Open **System Settings → Power Management → On AC Power**. Set the laptop lid action to **Lock screen** and apply. Leave the screen timeout enabled. This [KDE setting](https://docs.kde.org/stable_kf6/en/powerdevil/kcontrol/powerdevil/index.html) applies even when pico is closed. Keep your usual battery sleep settings unless you also want closed-lid operation on battery. Keep vents clear and suspend the laptop before putting it in a bag.

### What if a turn stays frozen after wake?

During actual system sleep, local processes pause and a model connection can break. After wake, pico refreshes the session. If the turn stays quiet for 15 seconds, pico checks pi. A responsive tool can continue without producing output. For a stalled response, choose **Keep waiting** or **Stop turn**. Check any files or tool results, then ask pi to continue in the same session. Pico never automatically resends the prompt.

If the whole window is frozen, press **Ctrl+Shift+R**. To distinguish system sleep from a display timeout, look for `[power] System suspending` and `[power] System resumed` in `pico-data/logs/pico.log`. The desktop may skip these notifications. A logged request to prevent sleep only confirms that pico made the request.

## Window recovery

### Why are there several pico processes but no window?

Electron runs the interface and some services in separate processes. The AppImage also has a mount process. A single open copy can account for several entries in a system monitor.

Launch the same AppImage again to bring its window back. Each portable copy uses its own `pico-data/` folder unless you override the location. A second launch with the same data folder brings back that copy. If the window is still missing, use the [recovery command below](#what-if-the-window-is-black-or-frozen).

On KDE Wayland, older releases could keep a normal-sized window hidden when hardware acceleration was off. [Update pico](GETTING_STARTED.md#updates) to 0.1.21 or later. You can leave acceleration off. If you need to open an older build, fully quit that copy first and try launching it with `--ozone-platform=x11` on a desktop with XWayland.

On a slow drive, the first launch may spend time unpacking pi. Check `pico-data/logs/pico.log` for the window and interface startup times.

### What if the window is black or frozen?

pico automatically reopens a crashed window and reconnects to the active session. If the window crashes again within a minute, pico opens the home screen. A persistent freeze brings up a **Reopen window** prompt.

If the window stays black, press **Ctrl+Shift+R** in pico. If the shortcut doesn't respond, run the same AppImage again from its folder while pico is still running.

```bash
./pico-0.1.35-x86_64.AppImage --recover-window
```

Both actions replace the window while agents and containers continue running. Pico restores saved chat history and keeps a copy of draft text in memory. You may need to reattach unsent images or reenter unsaved settings. Closing pico normally ends the app and can interrupt running work.

For recurring display failures, check the `[window]` lines in `pico-data/logs/pico.log` around the time of the failure. Once your agents finish, you can quit and launch the AppImage with `--disable-gpu` to test software rendering.

## Session recovery

### What if a profile is missing?

Open **Profiles** and check for unreadable folders. Close pico and back up the entire affected folder before making changes. Check that the folder and its files are readable and writable. If `profile.json` is incomplete, restore that file from a backup of this same profile and reopen pico. The ID in the file connects the profile to its containers and local approvals. Deleting the file or copying it from another profile can change that association.

If you normally open the data folder through a symbolic link, pico now uses its real path for container ownership. Before switching versions, check for old containers created through the alias. Save any files you need from them before removing those containers in Podman.


### What if pico cannot confirm the saved branch?

Open the existing session in the updated AppImage. Pico tracks extension commands such as `/perma on` across chat, terminal and restarts, even before your first prompt.

If an extension cancels a branch switch or a saved entry is missing, **Retry** tries the saved position again. **Open latest branch** opens the last recorded position after confirmation. It keeps all branches and sends no prompt. Check the conversation before continuing.

Older retries could leave permanent context off. Check `/perma status`. To return to an earlier saved state, enter `/tree`, turn on **Show extension states** and select the intended `pi-permanent-context/state-v1 · On` entry. This moves the conversation back to that point. Extensions may update their files when you switch branches.

If recovery still fails, keep the original profile intact. When reporting an issue, remove personal paths and credentials and follow the [private reporting guidance](../SECURITY.md#report-a-problem-privately).

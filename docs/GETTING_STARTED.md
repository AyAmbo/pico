# Getting started

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

pico runs on **Linux x86_64**. The AppImage includes Electron and pi. You need [Podman](https://podman.io) for the default container sessions and for downloading pi updates. Use a regular desktop account with rootless Podman where possible. The first container build downloads a base image and packages.

## Run the AppImage

Download `pico-0.1.22-x86_64.AppImage` and its `.sha256` file from **Releases**. Put both in a writable folder and open a terminal there. You can also [build them from source](BUILD.md).

```bash
sha256sum -c pico-0.1.22-x86_64.AppImage.sha256
chmod +x pico-0.1.22-x86_64.AppImage
./pico-0.1.22-x86_64.AppImage
```

Check that `sha256sum` prints **OK** before you launch the file. A checksum helps detect a damaged download. Only use builds from a source you trust.

On first launch, pico creates a **Default** profile and uses the system `tar` command to unpack pi into `pico-data/runtime/` beside the AppImage. Choose a writable location that supports symbolic links. This one-time setup can take longer on a slow drive.

The welcome screen checks Podman, pi, your model provider and the container image. If you see **Set up Podman**, open it, install or start Podman, then select **Refresh**. Once Podman is ready, pico may download and build the image while checking providers. Expand the progress bar at the bottom to see the build log.

## Connect a model

Open **Settings → Providers & models → Add provider**. Choose a built-in service, local preset or custom endpoint. [Connect a model](PROVIDERS.md), star it for new sessions and review your changes before saving.

If the model server runs on the same computer, a container can use a URL such as `http://host.containers.internal:1234/v1` for an OpenAI-compatible server. Use your server’s port and make sure it accepts connections from Podman. See [network settings](NETWORKING.md) for LAN and VPN options.

## Try a project

1. Choose **New session**. If an existing session failed while Podman was unavailable, **Retry** checks again and reopens it.
2. Open **Access → Give access to a folder…** and select a project. Leave it read-only for a first look. You can also work in the session’s own `/workspace`.
3. In **Chat**, ask *“Find the test suite. How would I run just the import tests?”* Watch the tools the agent uses. Press **Ctrl+J** to see the same conversation in **Terminal**.
4. To let the agent edit the project, review [folder access and tool permissions](PERMISSIONS.md) first.

## Updates

**Update pico** by closing the app, verifying the new AppImage and placing it beside the existing `pico-data/` folder. Launch the new file. Back up your data before upgrading.

**Update pi** separately inside the app. Choose **Settings → pi runtime → Update pi**. Pico downloads the new version in a temporary Podman container and tests it offline before switching. The download uses its own connection, independent of session VPNs and LAN restrictions. The first update may need to build the pico container image.

Running sessions keep their version until you restart them. If installation fails, your current version stays active. Use **Installed versions → Use this version** to switch back. Bundled startup and switching between installed versions work offline without Podman.

## Move a profile

Each profile has its own credentials, extensions, settings, sessions and workspaces. Close pico before moving a profile folder between installations. Copy the entire folder from `pico-data/profiles/` into the destination’s `profiles/` directory under an unused name. Keep the original until you verify the copy.

On the new computer, approve local folders and host sessions again. Linked project folders and Podman images stay on the original machine. [Rebuild a missing template](CONTAINERS.md#choose-a-container-template) from its saved recipe. Keep backups private. They may include API keys, VPN keys and conversations.

If the AppImage folder is read-only, pico asks where to keep its data and remembers your choice. Set `PICO_DATA_DIR` to specify another location.

## Data layout

```
pico-data/
├── app.json                  window, theme, active profile
├── runtime/pi/<version>/     managed pi versions for updates and rollback
├── profiles/<name>/          ← move this folder to export/import a profile
│   ├── profile.json
│   ├── agent/                pi's agent dir: settings.json, auth.json, models.json, packages, skills…
│   ├── policy.json           default permissions & folder grants
│   ├── collaboration.json    groups, Pico permissions and recent activity
│   ├── container.json        default container settings
│   ├── templates.json        custom recipes and profile default
│   ├── wireguard/            imported WireGuard configurations (private keys)
│   └── sessions/<id>/
│       ├── session.json      title, archive/pin state, per-session overrides
│       ├── side-chats.json   private side questions and answers
│       ├── side-<id>/        optional private workspace copy
│       ├── turn-breaks.json  recent pause and approval durations, when applicable
│       ├── pi/*.jsonl        pi transcripts
│       ├── attachments/      original uploaded images
│       ├── tools/            persistent user tools and caches for template sessions
│       └── workspace/        the session's virtual file system (/workspace)
├── electron/                 Chromium profile (cache, local storage)
└── logs/
```

See [the architecture guide](DESIGN.md) for the session lifecycle, permission checks and storage model.

# Getting started

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

pico runs on **Linux x86_64**. The AppImage includes Electron and pi. You need [Podman](https://podman.io) for the default container sessions and for downloading pi updates. Use a regular desktop account with rootless Podman where possible. The first container build downloads a base image and packages.

## Run the AppImage

**[Build the AppImage from source](BUILD.md)** or, when a binary is available, download `pico-0.1.35-x86_64.AppImage` and its `.sha256` file from [GitHub Releases](https://github.com/AyAmbo/pico/releases). Put both in a writable folder and open a terminal there.

```bash
sha256sum -c pico-0.1.35-x86_64.AppImage.sha256 &&
  chmod +x pico-0.1.35-x86_64.AppImage &&
  ./pico-0.1.35-x86_64.AppImage
```

These commands launch pico only if the SHA-256 check prints **OK**. If it fails, download both files again from the same trusted release. If startup reports a FUSE error, see [AppImage troubleshooting](FAQ.md#the-appimage-reports-a-fuse-error).

On first launch, pico creates a **Default** profile and uses the system `tar` command to unpack pi into `pico-data/runtime/` beside the AppImage. Choose a writable location that supports symbolic links. This one-time setup can take longer on a slow drive.

The welcome screen checks Podman, pi, your model provider and the container image. If you see **Set up Podman**, open it, install or start Podman, then select **Refresh**. Once Podman is ready, pico may download and build the image while checking providers. Expand the progress bar at the bottom to see the build log.

## Connect a model

Open **Settings → Providers & models → Add provider**. Choose a built-in service, local preset or custom endpoint. [Connect a model](PROVIDERS.md), star it for new sessions and review your changes before saving.

If the model server runs on the same computer, a container can use a URL such as `http://host.containers.internal:1234/v1` for an OpenAI-compatible server. Use your server’s port and make sure it accepts connections from Podman. See [network settings](NETWORKING.md) for LAN and VPN options.

## Try a project

Create a disposable folder with a small sample project, such as a script and a test. Keep credentials and personal files out of it. **Read-only** protects files from changes through the mount. The agent can still include their contents in requests to your model provider.

1. Choose **New session**. Set the model and thinking level in the header. By default, [pi starts](SESSIONS.md#starting-a-session) with your first message. Press **Start** to prepare the container earlier.
2. Open **Access → Give access to a folder…** and select the sample folder. Leave it read-only for a first look. You can also work in the session’s own `/workspace`.
3. In **Chat**, ask *“Where are the tests and how would I run them?”* Watch the tools the agent uses. Press **Ctrl+J** to see the same conversation in **Terminal**.
4. To let the agent edit the project, review [folder access and tool permissions](PERMISSIONS.md) first.

## Updates

**Update pico** by closing the app, verifying the new AppImage and placing it beside the existing `pico-data/` folder. Launch the new file. Back up your data before upgrading.

**Update pi** separately inside the app. Choose **Settings → pi runtime → Update pi**. Pico downloads the new version in a temporary Podman container and tests it offline before switching. The download uses its own connection, independent of session VPNs and LAN restrictions. The first update may need to build the pico container image. Pi’s own packages can be installed immediately. A newly published third-party dependency may require a 24-hour wait.

Running sessions keep their version until you restart them. If installation fails, your current version stays active. Use **Installed versions → Use this version** to switch back. Bundled startup and switching between installed versions work offline without Podman.

## Check the downloads

The AppImage has its own `.sha256` file. To check the attached source archive or both downloads, save `pico-0.1.35-SHA256SUMS` in the same folder and run the following command there.

```bash
sha256sum --check --ignore-missing pico-0.1.35-SHA256SUMS
```

Look for **OK** beside each file you plan to use. The command skips missing files. A checksum detects damaged downloads but cannot confirm who published them.

## Move a profile

Each profile has its own credentials, extensions, settings, sessions and workspaces. Close pico before moving a profile folder between installations. Copy the entire folder from `pico-data/profiles/` into the destination’s `profiles/` directory under an unused name. Keep the original until you verify the copy.

On the new computer, approve local folders and host sessions again. Linked project folders and Podman images stay on the original machine. [Rebuild a missing template](CONTAINERS.md#choose-a-container-template) from its saved recipe. Keep backups private. They may include API keys, VPN keys and conversations.

If the AppImage folder is read-only, pico asks where to keep its data and remembers your choice. Set `PICO_DATA_DIR` to specify another location.

## Back up and restore

1. Finish active work, close pico and wait for it to exit. Copy the complete `pico-data/` folder to private storage, including hidden files and symbolic links. Back up linked projects separately. Store important container files in the workspace or a linked folder first.
2. To restore everything, close pico, keep the current folder under a different name and copy the backup beside the AppImage as `pico-data/`. Avoid merging two data folders.
3. To restore just one profile beside an existing copy, use **Profiles → Import folder…** and select that profile’s folder in the backup. Pico copies it and assigns a separate identity if necessary.
4. Check the last messages, workspace files, provider settings and folder approvals before resuming work. Keep the backup until you have verified the result.

## Data layout

```
pico-data/
├── app.json                  window, theme, active profile, automatic cleanup
├── runtime/pi/<version>/     managed pi versions for updates and rollback
├── profiles/<name>/          ← move this folder to export/import a profile
│   ├── profile.json
│   ├── agent/                pi's agent dir: settings.json, auth.json, models.json, packages, skills…
│   ├── skill-library.json    imported skills and their groups
│   ├── removed-skills/       recoverable skill copies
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

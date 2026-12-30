# Building from source

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

Use Linux x86_64, Node.js 22.22.3 or a compatible current LTS, npm, Git (also required for tests from a source archive), GNU tar, Python 3 and a C++ build toolchain. Podman with slirp4netns builds the native installer for development, integration tests and packaging. Integration tests also need WireGuard kernel support. Electron tests need a graphical session or Xvfb.

The beta has been tested on Debian 13 with Podman 5.4.2, including X11 under Xvfb and startup on a virtual KDE Wayland display. For rootless desktop tests, use a recent Podman 5 release with `pasta` from the `passt` package.

```bash
npm ci
npm run check              # TypeScript, formatting, unit tests and build
npm run seed:pi            # install the locked pi seed for development
npm run dev                # use ./pico-data in the checkout
```

`npm run installer` builds pnpm from a pinned source archive in a temporary build container. Podman caches the layers after the first build. Allow extra time and several GiB of disk space. Neither Rust nor pnpm is needed on the host. See the [installer review](RELEASE.md#installer-dependency-review) for the audit steps.

After the checks, run `npm run dist` from the project root. It creates the AppImage and SHA-256 file in `dist/`. Fresh installations start with pi 1.11.0. Existing data folders keep their selected pi version until you change it in Settings.

## Run the tests

Run `npm run check` and `npm run seed:pi` first. The integration tests build the base and Standard images if missing. Allow time and network access for the first build.

For rootless testing, use one disposable image store for the entire run. Each desktop test has a separate data directory. Sharing this store across them lets integration tests build the base and Standard images once before any timed startup checks. Run the following in a fresh shell and keep it open for the desktop checks.

```bash
cache="$(mktemp -d)"
printf '[storage]\ndriver = "overlay"\nrootless_storage_path = "%s/images"\n' "$cache" > "$cache/storage.conf"
export CONTAINERS_STORAGE_CONF="$cache/storage.conf"
```

Run integration tests before launching the desktop tests. If the initial build takes longer than the test timeout, finish building the images and repeat in the same shell.

```bash
npm run test:integration
npm run e2e -- --list
```

Run the same desktop checks as GitHub Actions on a **trusted network**. The launcher starts an unauthenticated mock provider on a free port, runs the command and closes the server. It uses `ip` to select a local IPv4 address. Set `MOCK_BIND` to choose another address.

```bash
node tools/mock-llm/with-server.mjs xvfb-run -a npm run e2e
```

The launcher checks the provider on the host. It sets `MOCK_URL` to use `host.containers.internal` inside rootless containers because pasta can give the container the same LAN address as the host. Rootful sessions use the host's IPv4 address directly. For a single test, replace `npm run e2e` with a command such as `node tools/e2e/providers.mjs`.

The tests use disposable profiles. Use the [desktop testing guide](TESTING.md) to check a packaged AppImage or capture screenshots. See [release checks](RELEASE.md) for dependency audits. Close the test shell when finished to restore your usual Podman settings.

If a rootless worker runs but cannot pause, check the user session and Podman in the same environment that launches pico.

```bash
systemctl --user show --property=ControlGroup
podman info --format 'rootless={{.Host.Security.Rootless}} cgroups={{.Host.CgroupsVersion}} manager={{.Host.CgroupManager}} runtime={{.Host.OCIRuntime.Name}}'
```

The [Linux workflow](../.github/workflows/ci.yml) starts a systemd user manager, connects the job to its bus and uses cgroups v2 with crun. It checks pause and resume on a temporary container before building the installer. To repeat the desktop check after building, run `node tools/mock-llm/with-server.mjs xvfb-run -a node tools/e2e/power.mjs`.

## Licensing

pico is licensed under the [MIT License](../LICENSE). Third-party software retains its own licenses. The AppImage includes Electron and Chromium notices and `resources/THIRD_PARTY_NOTICES.txt`.

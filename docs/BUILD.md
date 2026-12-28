# Building from source

[pico home](../README.md) · [Guides](README.md) · [Screenshots](GALLERY.md) · [FAQ](FAQ.md)

Use Linux x86_64, Node.js 22.22.3 or a compatible current LTS, npm, GNU tar, Python 3 and a C++ build toolchain. Podman, slirp4netns and WireGuard kernel support are needed for the integration tests. Electron tests need a graphical session or Xvfb.

```bash
npm ci
npm run check              # TypeScript, formatting, unit tests and build
npm run seed:pi            # install the locked pi seed for development
npm run dev                # use ./pico-data in the checkout
```

`npm run dist` creates the AppImage and SHA-256 file in `dist/`. Fresh installations start with pi 1.11.0. Existing data folders keep their selected pi version until you change it in Settings.

## Run the tests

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

The tests use disposable profiles. See [release checks](RELEASE.md) for the full UI tour, packaged smoke test, dependency audits and screenshot review.

## Licensing

pico is licensed under the [MIT License](../LICENSE). Third-party software retains its own licenses. The AppImage includes Electron and Chromium notices and `resources/THIRD_PARTY_NOTICES.txt`.

# Release checks

Build from a clean Linux x86_64 checkout. Use a disposable test account or VM for Podman tests. Keep personal profiles, model credentials and VPN files outside the checkout.

## Source and dependencies

- Verify the source revision, version in `package.json`, lockfiles, MIT license, generated bridge and images. Confirm the pi version in `scripts/pi-seed/package.json` agrees with `pico.piVersion`.
- Run a secret scanner over both the checkout and its complete Git history. Check author metadata, remote addresses, generated files and screenshot text separately.
- Review advisories in all three scopes. Production-only npm reports exclude packages that are bundled explicitly, including the npm CLI used to install pi. Inspect its actual directory under `dist/linux-unpacked/resources/resources/npm`. Review high-severity results before distributing a build.

```bash
npm ci
npm run check
git diff --exit-code -- resources/bridge
npm run test:integration
npm run dist
npm audit --omit=dev
npm audit --prefix scripts/pi-seed
npm audit
```

CI runs on Linux pushes and pull requests. It fails on high or critical audit findings in the production dependency tree or pi seed, and critical findings in the full development tree. A successful CI run still requires review of outstanding advisories and the packaged contents.

## Desktop checks

Use the [mock provider setup](../README.md#run-the-tests) and run these commands while it is active. The tour needs an IPv4 mock server on the local network and an IPv4 LAN resolver. Set `MOCK_DNS` explicitly if the first system resolver is unsuitable.

```bash
scratch="$(mktemp -d)"
image="dist/pico-$(node -p 'require("./package.json").version')-x86_64.AppImage"
xvfb-run -a npm run e2e
xvfb-run -a node tools/e2e/tour.mjs "$scratch" "$scratch/tour"
xvfb-run -a node tools/e2e/appimage-smoke.mjs "$image" "$scratch/package"
xvfb-run -a node tools/e2e/shared-session.mjs "$image"
xvfb-run -a node tools/e2e/container-templates.mjs "$image"
xvfb-run -a node tools/e2e/metrics-layout.mjs "$image"
xvfb-run -a node tools/e2e/window-recovery.mjs "$image"
(cd dist && sha256sum -c *.AppImage.sha256)
```

The packaged test copies the AppImage into a separate temporary installation. Set `PICO_TEST_PI_UPDATE` to another published pi version to install it with Podman, switch back to the bundled version, reselect the download and start a session. Include a rootless run on a FUSE-mounted AppImage to verify that Podman can read bundled npm. The window test deliberately crashes and freezes its own renderer.

Check that a pre-template session keeps its container on upgrade. Verify a template session keeps user tools across a mount change and offers a retry for an unavailable APT mirror. Check all nine model columns in both Metrics views at normal and enlarged interface sizes. Inspect chat, terminal, grants, profiles, containers and settings in the captured images. Check small windows, zoom, light and dark themes. Only copy reviewed screenshots into `docs/screenshots`. The dashboard may contain resource measurements from the test machine.

## Candidate

- Compare the tagged or proposed commit to a fresh clone. Verify the rendered README, links and each image against the checked-out files.
- Check the AppImage, its SHA-256 file, Electron and Chromium notices and the generated third-party notices. Verify startup with a writable data directory on the target desktop.
- Keep the candidate private until release review and approval are complete. A checksum detects accidental changes but does not authenticate the publisher.

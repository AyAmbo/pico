# Release checks

[pico home](../README.md) · [Guides](README.md) · [Build and test](BUILD.md)

Build from a clean Linux x86_64 checkout. Use a disposable test account or VM for Podman tests. Keep personal profiles, model credentials and VPN files outside the checkout.

## Source and dependencies

- Verify the source revision, version in `package.json`, lockfiles, MIT license, generated bridge and images. Confirm the pi version in `scripts/pi-seed/package.json` agrees with `pico.piVersion`.
- Run a secret scanner over both the checkout and its complete Git history. Check author metadata, remote addresses, generated files and screenshot text separately.
- Review the production, seed and build dependency trees. Audit the native installer separately using `cargo-audit` with binary scanning support.

```bash
npm ci
npm run check
git diff --exit-code -- resources/bridge
npm run seed:pi
npm run test:integration
npm run dist
cargo audit bin dist/linux-unpacked/resources/resources/installer/pnpm
npm audit --omit=dev
npm audit --prefix scripts/pi-seed
npm audit
```

Linux checks run on pushes to `main`, pull requests and manual runs. Pushing a release tag alongside `main` triggers just one run. CI fails on high or critical findings in any npm scope and on vulnerabilities reported for the native installer. A successful CI run still requires review of outstanding advisories and the packaged contents.

### Installer dependency review

The [installer recipe](../scripts/installer/Containerfile) builds the Linux pnpm CLI from pinned upstream source and checks both the archive and the resulting Cargo lockfile. It applies the upstream dependency update for [RUSTSEC-2026-0620](https://rustsec.org/advisories/RUSTSEC-2026-0620.html). Remove that step when upgrading to a release which already contains the fix.

The build embeds dependency metadata with `cargo-auditable`. Verify that `cargo audit bin` reads the embedded inventory. An audit of the upstream workspace includes unrelated tools and test dependencies. Review warnings and check the version and license notices in `resources/installer`. Confirm the runtime image has the same pnpm checksum as the AppImage and excludes the retired npm CLI.

`npm run check` checks both JavaScript lockfiles. `npm run dist` inspects the unpacked application, its installer digest and the pi archive before writing the checksum. When updating Electron Builder, review the scoped tar, node-gyp and minimatch overrides and remove them when upstream supports the fixed versions.

## Desktop checks

Run the [desktop suite](TESTING.md#run-the-suite) on both the development build and the exact AppImage. Complete the [visual and platform checks](TESTING.md#what-to-verify). Record any skipped environments.

In the maintainer checkout, [verify the staged release and collect two independent reviews](MAINTAINERS.md#independent-reviews). Verification runs the automated builds and desktop tests above, including the [historical profiles and release comparison](TESTING.md#compare-two-builds). The audit, privacy, platform and documentation checks remain separate. Use the verified download for publication. Rebuilding it invalidates the package check if the bytes change.

## Candidate

- Write [release notes](../CHANGELOG.md) covering changes, migration steps and known limitations. Update versioned examples in the [setup guide](GETTING_STARTED.md) and [FAQ](FAQ.md).
- Compare the tagged or proposed commit to a fresh clone. Verify the rendered README, links and each image against the checked-out files.
- Check the AppImage, its SHA-256 file, Electron and Chromium notices and the generated third-party notices. Verify startup with a writable data directory on the target desktop.
- Keep the candidate private until release review and approval are complete. A checksum detects accidental changes but does not authenticate the publisher.

### Prepare the downloads

In a checkout of the public release tag with the built AppImage and its checksum in `dist/`, create a matching source archive and verify both downloads.

```bash
(
  set -e
  version="$(node -p 'require("./package.json").version')"
  v="pico-$version"
  test "$(git rev-parse HEAD)" = "$(git rev-parse "refs/tags/v$version^{commit}")"
  git -c tar.umask=0022 archive --format=tar.gz --prefix="$v/" -o "dist/$v-source.tar.gz" "refs/tags/v$version"
  cd dist
  sha256sum -c "$v-x86_64.AppImage.sha256"
  sha256sum "$v-x86_64.AppImage" "$v-source.tar.gz" > "$v-SHA256SUMS"
  sha256sum --check "$v-SHA256SUMS"
)
```

Include the AppImage, its `.sha256` file, the source archive and the `SHA256SUMS` list with the release. [Check the downloads](GETTING_STARTED.md#check-the-downloads) against the local files before announcing it.

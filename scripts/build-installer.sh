#!/bin/bash
# Keep the toolchain out of the AppImage. No project, credentials or profile
# directories are mounted during compilation. Podman caches completed layers.
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
container=
cleanup() {
  if [[ -n "$container" ]]; then podman rm "$container" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
podman build --network slirp4netns --layers --iidfile "$work/image" scripts/installer
container=$(podman create --network none "$(cat "$work/image")")
podman cp "$container:/installer" "$work/"
(cd "$work/installer" && sha256sum --check installer.sha256 && ./pnpm --version)
mkdir -p resources/installer
install -m 755 "$work/installer/pnpm" resources/installer/
install -m 644 "$work/installer/"{LICENSE,THIRD-PARTY-NOTICES.md,installer.sha256} resources/installer/

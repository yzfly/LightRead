#!/usr/bin/env bash
# Regenerate the offline npm and cargo sources that the Flatpak manifest needs,
# for one LightRead tag, or for a local checkout. Writes node-sources.json and
# cargo-sources.json next to this script. Needs git, curl, python3 (with venv)
# and network access.
#
#   packaging/flatpak/generate-sources.sh v2.15.0
#   packaging/flatpak/generate-sources.sh .        # lockfiles of the working tree
set -euo pipefail
tag=${1:?usage: generate-sources.sh vX.Y.Z | <checkout dir>}
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Pin the generators so a regenerated file only changes when the lockfiles do.
tools_rev=${FLATPAK_BUILDER_TOOLS_REV:-9d86d336a39b9af38b86f114b6ce5820fe260f91}
git clone --quiet --filter=blob:none https://github.com/flatpak/flatpak-builder-tools.git "$work/tools"
git -C "$work/tools" checkout --quiet "$tools_rev"

for f in package-lock.json src-tauri/Cargo.lock; do
  mkdir -p "$work/src/$(dirname "$f")"
  if [ -d "$tag" ]; then
    cp "$tag/$f" "$work/src/$f"
  else
    curl -fsSL "https://raw.githubusercontent.com/yzfly/LightRead/$tag/$f" -o "$work/src/$f"
  fi
done

python3 -m venv "$work/venv"
"$work/venv/bin/pip" install --quiet "$work/tools/node" aiohttp tomlkit
"$work/venv/bin/flatpak-node-generator" npm "$work/src/package-lock.json" -o "$here/node-sources.json"
"$work/venv/bin/python" "$work/tools/cargo/flatpak-cargo-generator.py" \
  "$work/src/src-tauri/Cargo.lock" -o "$here/cargo-sources.json"

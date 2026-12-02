#!/bin/sh
# platform: host-agnostic -- shipyard's stevedore seams assemble the pkg, on a Mac or Linux
#   usage: build_pkg.sh <version> <out.pkg>
#          The Signal preset: its conf in the product's tree. Its postinstall asks the installed
#          Porthole to materialize "Linux Signal Desktop.app", which the manifest declares as
#          generated so uninstall removes it. UPD_APP, when set, is the Sparkle updater
#          (build/build-updater.sh) to stage with its daily check.
set -eu
VERSION=$1; OUT=$2
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)
# Arguments first: a refusal must not depend on locating shipyard, which runs cmake.
if [ -n "${UPD_APP:-}" ] && [ ! -d "$UPD_APP" ]; then
  echo "build_pkg: UPD_APP set but no updater .app at $UPD_APP" >&2; exit 1
fi
. "$REPO/build/msc.sh"

ROOT="" SCR="" COMPONENT_DIR=""
trap 'rm -rf "$ROOT" "$SCR" "$COMPONENT_DIR"' EXIT
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/sig-preset.XXXXXX")
P="$ROOT/usr/local/mavergreen/signal-desktop/share/porthole/presets"
install -d "$P"
install -m 0644 "$REPO/signal-desktop.conf" "$P/signal-desktop.conf"
cp -R "$REPO/signal-desktop.assets" "$P/signal-desktop.assets"
# The release's version is part of the app's recipe: installing a release rebuilds the Linux app.
printf 'APP_VERSION=%s\n' "$VERSION" >> "$P/signal-desktop.conf"
if [ -f "$REPO/signal-desktop.menu.json" ]; then install -m 0644 "$REPO/signal-desktop.menu.json" "$P/signal-desktop.menu.json"; fi

SCR=$(mktemp -d "${TMPDIR:-/tmp}/sig-scripts.XXXXXX")
set -- --stage "$ROOT" --product signal-desktop --name "Signal Desktop for Mavericks" \
  --version "$VERSION" --generated "Applications/Linux Signal Desktop.app" \
  --requires 'porthole>=20261202.4' --postinstall-hook "$HERE/postinstall-hook.sh" \
  --scripts-out "$SCR"
# The Sparkle updater (build/build-updater.sh), and its daily check: releases reach installed Macs.
if [ -n "${UPD_APP:-}" ]; then
  set -- "$@" --updater-app "$UPD_APP"
fi
sh "$SHIPYARD/stage_product.sh" "$@"

COMPONENT_DIR=$(mktemp -d "${TMPDIR:-/tmp}/sig-pkg.XXXXXX")
sh "$SHIPYARD/build_component_pkg.sh" --root "$ROOT" --identifier dev.mavergreen.signal-desktop --version "$VERSION" \
  --install-location / --scripts "$SCR" --out "$COMPONENT_DIR/mavericks-signal-desktop-component.pkg" >&2

mkdir -p "$(dirname "$OUT")"
sh "$SHIPYARD/set_install_floor.sh" --identifier dev.mavergreen.signal-desktop --title "Signal Desktop for Mavericks" \
  --component "$COMPONENT_DIR/mavericks-signal-desktop-component.pkg" --out "$OUT" --require-scripts >&2

echo "Built $OUT"

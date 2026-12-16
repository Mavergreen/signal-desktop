#!/bin/sh
# platform: host-agnostic
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
upstream=$(cat "$repo/UPSTREAM_VERSION")
if ! printf '%s\n' "$upstream" | awk '/^[0-9]+\.[0-9]+\.[0-9]+$/ { stable = 1 } END { exit !(NR == 1 && stable) }'; then
  echo 'Expected one stable Signal version in UPSTREAM_VERSION' >&2
  exit 1
fi
sed -e "s/^APT_PKGS=signal-desktop$/APT_PKGS=signal-desktop=$upstream/" \
    -e 's/^UPDATE=.*/UPDATE=pin/' "$repo/signal-desktop.conf"

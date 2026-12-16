#!/bin/sh
# platform: host-agnostic
set -eu
assets=$(cd "$(dirname "$0")" && pwd)
archive=${1:-/opt/Signal/resources/app.asar}
for adapter in replies menus preferences camera sheet; do
  node "$assets/patch-signal-$adapter.cjs" "$archive"
done

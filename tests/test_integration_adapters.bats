#!/usr/bin/env bats
# platform: host-agnostic
setup() {
  command -v node >/dev/null || skip 'requires Node for JavaScript contract tests'
  REPO="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
}

@test "Signal's native menu controls detached Preferences availability" {
  node "$REPO/tests/menus/bridge.cjs"
}

@test "Signal leaves built-in Settings intact when its vendor renderer changes" {
  node "$REPO/tests/preferences/install.cjs"
}

@test "Signal routes Settings to one reusable Preferences window" {
  node "$REPO/tests/preferences/navigation.cjs"
}

@test "Signal clears a stalled camera and recovers the same device while enabled" {
  node "$REPO/tests/device-forwarding/recovery.cjs"
}

@test "Signal forwards the native timer choices using its existing ranges" {
  node "$REPO/tests/sheets/timer.cjs"
}

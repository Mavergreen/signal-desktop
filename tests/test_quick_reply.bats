#!/usr/bin/env bats
# platform: host-agnostic
setup() {
  REPO="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/signal-reply-test.XXXXXX")
}
teardown() { rm -rf "$WORK"; }
@test "Signal quick reply detects hook features and preserves unsupported apps" {
  command -v node >/dev/null || skip 'requires Node for JavaScript contract tests'
  run node "$REPO/tests/quick-reply/features.cjs"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}
@test "Signal quick reply preserves send checks and drafts" {
  command -v node >/dev/null || skip 'requires Node for JavaScript contract tests'
  run node "$REPO/tests/quick-reply/adapter.cjs"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}
@test "Signal package carries its local adapter and build parser" {
  sh "$REPO/packaging/macos/build_pkg.sh" 0.0.0 "$WORK/out.pkg" >/dev/null
  command -v pkgutil >/dev/null || skip 'pkg payload inspection requires macOS'
  pkgutil --expand "$WORK/out.pkg" "$WORK/pkg"
  files=$(lsbom -s "$WORK/pkg/mavericks-signal-desktop-component.pkg/Bom")
  for item in porthole-signal-replies.cjs patch-signal-replies.cjs patch-signal-preferences.cjs porthole-signal-preferences.cjs patch-signal-sheet.cjs porthole-signal-sheet.cjs vendor/acorn.cjs vendor/acorn-LICENSE; do
    [[ "$files" == *"presets/signal-desktop.assets/$item"* ]] || { echo "missing asset: $item"; return 1; }
  done
}
@test "Signal image enables the adapter through its preset assets" {
  PORTHOLE_MATERIALIZE_NO_ICON=1 "$REPO/../mavergreen-porthole/bin/porthole" materialize "$REPO/signal-desktop.conf" --apps-dir "$WORK/apps" >/dev/null
  file="$WORK/apps/Linux Signal Desktop.app/Contents/Resources/signal-desktop/Dockerfile"
  grep -q 'COPY preset-assets/' "$file"
  grep -q 'RUN node /usr/local/share/porthole/preset-assets/patch-signal-replies.cjs' "$file"
  grep -q '&& node /usr/local/share/porthole/preset-assets/patch-signal-preferences.cjs' "$file"
  grep -q '&& node /usr/local/share/porthole/preset-assets/patch-signal-sheet.cjs' "$file"
}

@test "Signal notification targets survive restart without crossing profiles" {
  command -v node >/dev/null || skip 'requires Node for JavaScript contract tests'
  run node "$REPO/tests/quick-reply/navigation.cjs"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}

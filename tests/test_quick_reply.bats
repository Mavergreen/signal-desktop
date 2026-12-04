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
@test "Signal notification targets survive restart without crossing profiles" {
  command -v node >/dev/null || skip 'requires Node for JavaScript contract tests'
  run node "$REPO/tests/quick-reply/navigation.cjs"
  [ "$status" -eq 0 ] || { echo "$output"; return 1; }
}

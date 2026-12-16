#!/bin/sh
# platform: host-agnostic -- requires APT and dpkg to verify and unpack the vendor package
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/signal-adapters.XXXXXX")
trap 'rm -rf "$work"' EXIT
sh "$repo/build/render-preset.sh" > "$work/preset.conf"
. "$work/preset.conf"
cd "$work"
mkdir lists
curl --fail --silent --show-error --location "$APT_KEY_URL" --output signal.asc
gpg --batch --dearmor --output signal.gpg signal.asc
printf '%s\n' "$APT_REPO" | sed "s|signed-by=[^] ]*|signed-by=$work/signal.gpg|" > signal.list
apt_signal() {
  apt-get -o Dir::Etc::sourcelist="$work/signal.list" -o Dir::Etc::sourceparts=- \
    -o Dir::State::lists="$work/lists" -o Dir::Etc::trustedparts=- -o Dir::Etc::trusted=/dev/null \
    -o Debug::NoLocking=true -o APT::Sandbox::User="$(id -un)" "$@"
}
apt_signal -o APT::Update::Error-Mode=any update
echo "Checking shipped Signal adapters against $APT_PKGS"
if ! apt_signal download "$APT_PKGS"; then
  echo "Could not download $APT_PKGS from Signal's signed APT index" >&2
  exit 1
fi
dpkg-deb -x ./signal-desktop_*_amd64.deb vendor
archive=vendor/opt/Signal/resources/app.asar
sh "$repo/signal-desktop.assets/apply-signal-adapters.sh" "$archive"
node "$repo/tests/preferences/check-installed.cjs" "$archive"
node "$repo/tests/preferences/vendor-hook.cjs" "$archive"

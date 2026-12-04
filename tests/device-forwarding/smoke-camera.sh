#!/bin/sh
# platform: host-agnostic -- runs an isolated Docker fixture
# Use the Signal image's Electron binary with synthetic frames and a private session.
set -eu
test_dir=$(cd "$(dirname "$0")" && pwd)
signal_root=$(dirname "$(dirname "$test_dir")")
engine="${PORTHOLE_SOURCE:-$signal_root/../mavergreen-porthole}"
engine=$(cd "$engine" && pwd)
image="${1:-mavericks-signal-desktop:latest}"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/signal-camera-smoke.XXXXXX")
trap 'rm -rf "$fixture"' EXIT
cp "$test_dir/camera-main.js" "$test_dir/camera-feed.py" "$fixture/"
cp "$signal_root/signal-desktop.assets/porthole-signal-camera.cjs" "$fixture/"
cp "$engine"/base/porthole_camera_*.py "$engine"/base/porthole_device_*.py "$fixture/"
cp -R "$engine/base/camera" "$fixture/"
node - "$signal_root" "$fixture" <<'JS'
const fs = require('node:fs');
const [, , repo, dir] = process.argv;
const { encodeArchive } = require(repo + '/signal-desktop.assets/patch-signal-replies.cjs');
const manifest = Buffer.from(JSON.stringify({ name: 'camera-probe', version: '1.0.0', main: 'main.js' }));
const source = fs.readFileSync(dir + '/camera-main.js');
const files = {
    'package.json': { offset: '0', size: manifest.length },
    'main.js': { offset: String(manifest.length), size: source.length }
};
fs.writeFileSync(dir + '/app.asar', encodeArchive({ files }, Buffer.concat([manifest, source])));
JS
printf '%s\n' '<!doctype html><title>Camera probe</title><video muted playsinline></video>' > "$fixture/index.html"
cat > "$fixture/run.sh" <<'LINUX'
#!/bin/sh
set -eu
cd /tmp/porthole-camera-probe
pipewire >pipewire.log 2>&1 &
attempt=0
while [ ! -S "$XDG_RUNTIME_DIR/pipewire-0" ] && [ "$attempt" -lt 60 ]; do
  attempt=$((attempt+1))
  sleep .1
done
wireplumber >wireplumber.log 2>&1 &
python3 camera-feed.py >feed.log 2>&1 &
feed=$!
if ! timeout 26 /opt/Signal/signal-desktop --no-sandbox --disable-gpu; then
  cat feed.log pipewire.log wireplumber.log
  exit 1
fi
wait "$feed"
cat feed.log
LINUX
tar -C "$fixture" -cf - . | docker run --rm -i --network none --entrypoint sh "$image" -ec '
  mkdir /tmp/porthole-camera-probe /tmp/probe-xdg /tmp/probe-home
  tar -xf - -C /tmp/porthole-camera-probe
  cd /tmp/porthole-camera-probe
  chown -R signal:signal . /tmp/probe-xdg /tmp/probe-home
  chmod 700 /tmp/probe-xdg /tmp/probe-home
  cp app.asar /opt/Signal/resources/app.asar
  cp camera/porthole-camera.portal /usr/share/xdg-desktop-portal/portals/
  cp camera/*.service /usr/share/dbus-1/services/
  cp camera/porthole-camera.conf /etc/xdg/xdg-desktop-portal/porthole-portals.conf
  cp porthole_camera_endpoint.py porthole_camera_access.py /usr/local/lib/
  runuser -u signal -- env HOME=/tmp/probe-home XDG_RUNTIME_DIR=/tmp/probe-xdg XDG_CURRENT_DESKTOP=Porthole \
    dbus-run-session -- xvfb-run -a sh ./run.sh
'

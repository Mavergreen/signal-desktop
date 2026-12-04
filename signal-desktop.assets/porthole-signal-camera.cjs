'use strict';

function createCameraRecovery({media, TrackProcessor, stallMs = 3500, retryMs = 2000}) {
  const active = new WeakMap();

  function updatePreview(owner) {
    const state = active.get(owner);
    if (!state?.unavailable) return;
    const video = owner.localPreview;
    if (state.status?.previousElementSibling === video && state.status?.isConnected) return;
    state.status?.remove();
    if (!video?.parentElement) return;
    const status = video.ownerDocument.createElement('span');
    status.setAttribute('role', 'status');
    status.textContent = 'Camera unavailable';
    status.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;padding:4px;' +
      'background:#202124;color:white;text-align:center;font-size:12px;pointer-events:none';
    video.insertAdjacentElement('afterend', status);
    state.status = status;
  }

  function stop(owner) {
    const state = active.get(owner);
    if (!state) return;
    active.delete(owner);
    clearTimeout(state.timer);
    state.release?.();
    state.status?.remove();
  }

  function watch(owner, stream, options) {
    stop(owner);
    if (!TrackProcessor || options.mediaStream || options.screenShareSourceId !== undefined) return;
    const [track] = stream.getVideoTracks();
    const id = track?.getSettings().deviceId;
    if (!id) return;
    let reader, monitor;
    try {
      monitor = track.clone();
      reader = new TrackProcessor({track: monitor}).readable.getReader();
    } catch {
      monitor?.stop();
      return;
    }
    const state = {unavailable: false};
    active.set(owner, state);
    const current = () => active.get(owner) === state;
    const constraints = track.getConstraints();
    function release() {
      state.release = undefined;
      track.removeEventListener?.('ended', lost);
      monitor.stop();
      void reader.cancel().catch(() => {});
    }
    state.release = release;
    track.addEventListener?.('ended', lost, {once: true});

    function retry() {
      state.timer = setTimeout(async () => {
        if (!current()) return;
        updatePreview(owner);
        try {
          const devices = (await media.enumerateDevices()).filter(device => device.kind === 'videoinput');
          const named = devices.filter(device => track.label && device.label === track.label);
          const device = devices.find(device => device.deviceId === id) ?? (named.length === 1 ? named[0] : undefined);
          if (!current()) return;
          if (device && !owner.spawnedSenderRunning) {
            const replacement = await media.getUserMedia({
              audio: false, video: {...constraints, deviceId: {exact: device.deviceId}},
            });
            if (!current()) {
              replacement.getTracks().forEach(candidate => candidate.stop());
              return;
            }
            owner.mediaStream = replacement;
            watch(owner, replacement, options);
            owner.updateLocalPreviewSourceObject();
            if (owner.sender) owner.spawnSender(replacement, owner.sender);
            return;
          }
        } catch {
          // Electron can list a PipeWire device while its node is still being recreated.
        }
        if (current()) retry();
      }, retryMs);
    }

    function lost() {
      if (!current() || state.unavailable || owner.mediaStream !== stream) return;
      state.unavailable = true;
      clearTimeout(state.timer);
      release();
      owner.mediaStream = undefined;
      track.stop();
      owner.updateLocalPreviewSourceObject();
      updatePreview(owner);
      retry();
    }

    function checkForFrames() {
      clearTimeout(state.timer);
      state.timer = setTimeout(lost, stallMs);
    }
    checkForFrames();
    void (async () => {
      try {
        while (current() && !state.unavailable) {
          const frame = await reader.read();
          if (frame.done) break;
          frame.value.close();
          if (current() && !state.unavailable) checkForFrames();
        }
      } catch {
        // A PipeWire disconnect can close the frame reader.
      } finally {
        lost();
        reader.releaseLock();
      }
    })();
  }

  return {watch, stop, updatePreview};
}

function getRecovery(window) {
  return createCameraRecovery({
    media: window.navigator.mediaDevices,
    TrackProcessor: window.MediaStreamTrackProcessor,
  });
}

module.exports = {createCameraRecovery, getRecovery};

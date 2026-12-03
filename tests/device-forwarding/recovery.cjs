'use strict';

const assert = require('node:assert/strict');
const {createCameraRecovery} = require('../../signal-desktop.assets/porthole-signal-camera.cjs');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  const makeStream = id => {
    let controller;
    const frames = new ReadableStream({start(value) { controller = value; }});
    const track = {
      label: 'USB camera', frames,
      getSettings: () => ({deviceId: id}), getConstraints: () => ({width: {ideal: 640}}),
      clone() { return {...this, stop() {}}; },
      stop() { this.stopped = true; try { controller.close(); } catch {} },
    };
    return {getVideoTracks: () => [track], track, frame: () => controller.enqueue({close() {}})};
  };

  const initial = makeStream('original');
  const restored = makeStream('restored');
  let available = [];
  const queries = [];
  const media = {
    enumerateDevices: async () => available,
    getUserMedia: async options => { queries.push(options); return restored; },
  };
  const recovery = createCameraRecovery({
    TrackProcessor: class { constructor({track}) { this.readable = track.frames; } },
    media, stallMs: 25, retryMs: 5,
  });
  const previewStates = [];
  const sender = {};
  const owner = {mediaStream: initial, sender,
    updateLocalPreviewSourceObject() { previewStates.push(this.mediaStream); },
    spawnSender(stream, target) { assert.equal(stream, restored); assert.equal(target, sender); },
  };
  recovery.watch(owner, initial, {});
  initial.frame();
  await wait(45);
  assert.equal(owner.mediaStream, undefined);
  assert.equal(initial.track.stopped, true);
  assert.equal(previewStates.at(-1), undefined);
  assert.equal(queries.length, 0);
  available = [{kind: 'videoinput', label: 'Different camera', deviceId: 'other'}];
  await wait(15);
  assert.equal(queries.length, 0);
  available = [{kind: 'videoinput', label: 'USB camera', deviceId: 'restored'}];
  await wait(15);
  assert.deepEqual(queries, [{audio: false, video: {width: {ideal: 640}, deviceId: {exact: 'restored'}}}]);
  assert.equal(owner.mediaStream, restored);
  assert.equal(previewStates.at(-1), restored);
  recovery.stop(owner);
  await wait(40);
  assert.equal(queries.length, 1);
  assert.equal(owner.mediaStream, restored);
  console.log('PASS clears a stalled camera, retries the same camera, and cancels recovery on stop');
}

main().catch(error => { console.error(error); process.exitCode = 1; });

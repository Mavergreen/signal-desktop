'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {encodeArchive} = require('../../signal-desktop.assets/patch-signal-replies.cjs');
const {install, patchMain} = require('../../signal-desktop.assets/patch-signal-preferences.cjs');

const main = Buffer.from(`
  function register(window) {
    window.webContents.setWindowOpenHandler(details => ({action: 'deny'}));
  }
  class Settings {
    openSettingsTab() {
      if (this.window) this.window.webContents.send('open-settings-tab');
    }
  }
`);
assert.match(patchMain(main.toString()), /__portholePreferences/);
const preload = Buffer.from('console.log("Signal changed its Settings renderer");');
const archive = encodeArchive({
  files: {bundles: {files: {
    'main.js': {offset: '0', size: main.length},
    preload: {files: {'main.js': {offset: String(main.length), size: preload.length}}},
  }}},
}, Buffer.concat([main, preload]));
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-preferences-'));
try {
  const file = path.join(temporary, 'app.asar');
  fs.writeFileSync(file, archive);
  assert.equal(install(file), false);
  assert.deepEqual(fs.readFileSync(file), archive);
  assert.deepEqual(fs.readdirSync(temporary), ['app.asar']);
} finally {
  fs.rmSync(temporary, {recursive: true, force: true});
}
console.log('PASS an unsupported renderer leaves both Signal bundles intact');

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {readArchive} = require('../../signal-desktop.assets/patch-signal-replies.cjs');

const {header, content} = readArchive(fs.readFileSync(process.argv[2]));
function bundle(parts) {
  const entry = parts.reduce((node, name) => node.files[name], header);
  const offset = Number(entry.offset);
  return content.subarray(offset, offset + entry.size).toString();
}

const main = bundle(['bundles', 'main.js']);
const preload = bundle(['bundles', 'preload', 'main.js']);
assert(main.includes('/* porthole-signal-menus:1 */'), 'Signal did not install the native menu hook');
assert(main.includes('/* porthole-signal-preferences:1 */'), 'Signal did not install the Preferences main hook');
assert(preload.includes('/* porthole-signal-preferences:1 */'), 'Signal did not install the Preferences preload hook');
console.log('Signal native menu and both detached Preferences hooks are installed');

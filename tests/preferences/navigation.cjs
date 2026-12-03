'use strict';

const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createMainBridge, createRendererBridge, FRAME, MOUNTED} = require('../../signal-desktop.assets/porthole-signal-preferences.cjs');

function fixture(allowWindow) {
  const element = () => ({
    style: {}, childElementCount: 1, append() {}, remove() {},
  });
  const document = {body: element(), head: element(), documentElement: element(),
    createElement: element, querySelectorAll: () => []};
  const child = {document: {...document, body: element()}, focus() {}, addEventListener() {}};
  const window = {document, MutationObserver: class { observe() {} }, setTimeout() {}, clearTimeout() {}};
  let opened = 0;
  const bridge = createRendererBridge(window, () => {
    opened++;
    return allowWindow ? child : null;
  });
  const requests = [];
  const presentations = [];
  bridge.bindMainTransport({invoke: async channel => { requests.push(channel); return true; },
    send: channel => presentations.push(channel)});
  bridge.ready(true);
  return {bridge, requests, presentations, opens: () => opened};
}

(async () => {
  const root = {tab: 'settings', details: {page: 'profile'}};
  const notifications = {tab: 'settings', details: {page: 'notification-profiles'}};
  const chats = {tab: 'chats'};
  for (const location of [root, notifications]) {
    const {bridge, requests, presentations, opens} = fixture(true);
    assert.equal(await bridge.route(location, 'settings', bridge.routeContext(location, 'settings')), true);
    assert.deepEqual(bridge.locationOr(chats), location);
    assert.equal(opens(), 1);
    assert.deepEqual(requests, ['porthole:preferences-authorize']);
    assert.deepEqual(presentations, ['porthole:preferences-focus']);
    assert.equal(await bridge.route(notifications, 'settings', bridge.routeContext(notifications, 'settings')), true);
    assert.equal(opens(), 1);
    assert.deepEqual(presentations, ['porthole:preferences-focus', 'porthole:preferences-focus']);
    assert.equal(await bridge.route(chats, 'settings', bridge.routeContext(chats, 'settings')), false);
  }
  const {bridge} = fixture(false);
  assert.equal(await bridge.route(notifications, 'settings', bridge.routeContext(notifications, 'settings')), false);
  assert.equal(bridge.locationOr(chats), chats);
  assert.equal(bridge.hideSettingsButton(), false, 'restore built-in Settings if Electron denies the popup');
  console.log('PASS shared Settings navigation opens and reuses Preferences, preserving the requested page');
})().catch(error => { console.error(error); process.exitCode = 1; });

const ipcMain = new EventEmitter();
ipcMain.handle = () => {};
const contents = new EventEmitter();
contents.mainFrame = {};
contents.send = () => {};
const parent = new EventEmitter();
parent.webContents = contents;
parent.isDestroyed = () => false;
const mainBridge = createMainBridge(ipcMain);
mainBridge.track(parent);
mainBridge.ready(parent, true);
ipcMain.emit(MOUNTED, {sender: contents, senderFrame: contents.mainFrame}, true);
const events = [];
const child = new EventEmitter();
child.webContents = new EventEmitter();
child.webContents.setWindowOpenHandler = () => {};
child.setMenuBarVisibility = () => {};
child.isDestroyed = () => false;
let minimized = true;
child.isMinimized = () => minimized;
child.restore = () => { events.push('restore'); minimized = false; };
child.show = () => events.push('show');
child.focus = () => events.push('focus');
mainBridge.opened(parent, child, {url:'about:blank', frameName: FRAME});
ipcMain.emit('porthole:preferences-focus', {sender: contents, senderFrame: {}});
assert.deepEqual(events, []);
ipcMain.emit('porthole:preferences-focus', {sender: contents, senderFrame: contents.mainFrame});
mainBridge.open(parent);
assert.deepEqual(events, ['restore', 'show', 'focus', 'show', 'focus']);
console.log('PASS Settings restores a minimized window and focuses it through either invocation path');

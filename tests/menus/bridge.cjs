'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {once} = require('node:events');
const {createMenuBridge} = require('../../signal-desktop.assets/porthole-signal-menus.cjs');
const {patchSource} = require('../../signal-desktop.assets/patch-signal-menus.cjs');

const fixture = 'function build(){const template=make(options,i18nContext().i18n), menu=E.Menu.buildFromTemplate(template);E.Menu.setApplicationMenu(menu), w?.webContents.send("window:set-menu-options",{});}';
assert.match(patchSource(fixture), /publish\(menu,\(\)=>w/);
assert.equal(patchSource(patchSource(fixture)), patchSource(fixture));
assert.throws(() => patchSource(fixture.replace('window:set-menu-options', 'other')), /Unsupported/);

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate) {
  for (let index = 0; index < 150; index++) {
    const result = predicate();
    if (result) return result;
    await delay(10);
  }
  throw Error('Timed out waiting for menu bridge');
}

(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'porthole-menu-'));
  const socketPath = path.join(directory, 'menu.sock');
  const settingsStates = [];
  const bridge = createMenuBridge({socketPath, settingsPresented: (target, enabled) => {
    assert.equal(target, window);
    settingsStates.push(enabled);
  }});
  let visible = true;
  let clicks = 0;
  const window = {
    autoHideMenuBar: true,
    isDestroyed: () => false,
    isMenuBarVisible: () => visible,
    setMenuBarVisibility: value => { visible = value; },
    webContents: {},
  };
  const about = {label: 'About Signal', click(event, target) { assert.equal(target, window); clicks++; }};
  const menu = {items: [
    {label:'File', submenu:{items:[{label:'Settings', accelerator:'CommandOrControl+,'}, {role:'quit'}]}},
    {label:'Edit', submenu:{items:[{role:'copy'}, {label:'Paste and Match Style', role:'pasteAndMatchStyle'}]}},
    {label:'Help', submenu:{items:[about]}},
  ]};
  let connection;
  try {
    bridge.publish(menu, () => window, {file:'File', edit:'Edit', view:'View', window:'Window', help:'Help', about:'About Signal', settings:'Settings'});
    await waitFor(() => fs.existsSync(socketPath));
    connection = net.createConnection(socketPath);
    await once(connection, 'connect');
    connection.setEncoding('utf8');
    let buffer = '';
    const packets = [];
    connection.on('data', chunk => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        packets.push(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
      }
    });
    const send = payload => connection.write(JSON.stringify(payload) + '\n');
    send({t:'hello', v:1});
    const first = await waitFor(() => packets[0]);
    assert.equal(visible, true);
    assert.deepEqual(settingsStates, []);
    assert.deepEqual(first.root.map(menu => menu.slot), ['file','edit','help']);
    assert.equal(first.root[0].children.length, 1);
    const item = first.root[2].children[0];
    assert.equal(item.slot, 'about');
    send({t:'invoke', id:item.id, revision:first.revision});
    send({t:'presented', revision:first.revision});
    await waitFor(() => !visible);
    assert.deepEqual(settingsStates, [true]);
    assert.equal(clicks, 0);
    send({t:'invoke', id:item.id, revision:first.revision});
    await waitFor(() => clicks === 1);
    about.enabled = false;
    const next = await waitFor(() => packets[1]);
    send({t:'presented', revision:next.revision});
    send({t:'invoke', id:item.id, revision:first.revision});
    send({t:'invoke', id:item.id, revision:next.revision});
    connection.end();
    await waitFor(() => visible);
    assert.deepEqual(settingsStates, [true, false]);
    assert.equal(window.autoHideMenuBar, true);
    assert.equal(clicks, 1);
    console.log('PASS menu patch guard, localized placement, live state, stale invocation and disconnect restore');
  } finally {
    connection?.destroy();
    bridge.stop();
    fs.rmSync(directory, {recursive:true,force:true});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

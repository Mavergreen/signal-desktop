'use strict';

const net = require('node:net');
const fs = require('node:fs');
const SOCKET = '/run/user/1000/porthole-menu.sock';
const STANDARD_ROLES = new Set([
  'undo', 'redo', 'cut', 'copy', 'paste', 'selectall', 'minimize', 'close', 'quit',
]);

function accelerator(value) {
  if (!value) return undefined;
  const parts = value.toLowerCase().split('+');
  const key = parts.pop();
  const mods = parts.map(part => ({
    commandorcontrol: 'cmd', cmdorctrl: 'cmd', command: 'cmd', cmd: 'cmd',
    control: 'ctrl', ctrl: 'ctrl', shift: 'shift', alt: 'alt', option: 'alt',
  })[part]);
  if (key.length === 1 && mods.every(Boolean)) return {key, mods};
  return undefined;
}

function createMenuBridge({listen = net.createServer, socketPath = SOCKET,
  settingsPresented = (window, presented) => globalThis.__portholePreferences?.ready(window, presented)} = {}) {
  let client, source, server, timer, releaseWindow;
  let revision = 0, nextID = 0, published, acknowledged;
  const ids = new WeakMap();
  let settingsWindow;
  function presentSettings(window) {
    if (window === settingsWindow) return;
    if (settingsWindow) settingsPresented(settingsWindow, false);
    settingsWindow = window;
    if (window) settingsPresented(window, true);
  }
  function restore() {
    presentSettings(undefined);
    if (releaseWindow) releaseWindow();
    releaseWindow = undefined;
  }
  function hide() {
    const window = source?.getWindow();
    if (!window || window.isDestroyed()) return;
    if (!releaseWindow) {
      const autoHide = window.autoHideMenuBar;
      const visible = window.isMenuBarVisible();
      releaseWindow = () => {
        if (!window.isDestroyed()) {
          window.autoHideMenuBar = autoHide;
          window.setMenuBarVisibility(visible);
        }
      };
    }
    if (window.autoHideMenuBar) window.autoHideMenuBar = false;
    if (window.isMenuBarVisible()) window.setMenuBarVisibility(false);
  }
  function snapshot() {
    const lookup = new Map();
    function node(item, depth, parent) {
      if (depth > 8 || lookup.size >= 512) throw Error('Menu exceeds bridge limits');
      if (!ids.has(item)) ids.set(item, ++nextID);
      const id = ids.get(item);
      const role = item.role?.toLowerCase();
      if (STANDARD_ROLES.has(role)) return null;
      const slot = !depth ? source.slots[item.label] :
        parent === 'help' && item.label === source.about ? 'about' :
        parent === 'file' && item.label === source.settings ? 'settings' :
        role === 'togglefullscreen' ? 'fullscreen' : undefined;
      const enabled = item.enabled !== false;
      const visible = item.visible !== false;
      lookup.set(id, {item, slot, enabled, visible});
      const children = item.submenu?.items.map(child => node(child, depth + 1, slot)).filter(Boolean);
      if (children) {
        for (let i = children.length - 1; i >= 0; i--) {
          if (children[i].role === 'separator' && (i === 0 || i === children.length - 1 || children[i - 1].role === 'separator')) children.splice(i, 1);
        }
        if (!children.length) return null;
      }
      const label = String(item.label || '').replace(/&&|&/g, match => match === '&&' ? '&' : '').slice(0, 256);
      const type = children ? 'submenu' : ['separator', 'checkbox', 'radio'].includes(item.type) ? item.type : 'item';
      return {
        id, label, role: type, slot, enabled, visible, children,
        accel: accelerator(item.accelerator || item.getDefaultRoleAccelerator?.()),
        checked: ['checkbox', 'radio'].includes(type) ? Boolean(item.checked) : undefined,
      };
    }
    return {root: source.menu.items.map(item => node(item, 0)).filter(Boolean), lookup};
  }
  function refresh() {
    if (!client?.ready || !source) return;
    const window = source.getWindow();
    if (!window || window.isDestroyed()) return;
    try {
      const {root, lookup} = snapshot();
      if (!root.length) throw Error('Empty native menu');
      const signature = JSON.stringify(root);
      if (signature !== published?.signature || window !== published.window) {
        if (window !== published?.window) restore();
        published = {signature, lookup, window, revision: ++revision};
        acknowledged = 0;
        if (client.writableLength > 262144) throw Error('Menu receiver fell behind');
        client.write(JSON.stringify({t: 'menu', root, revision}) + '\n');
      } else if (acknowledged === published.revision) {
        hide();
      }
    } catch {
      client.destroy();
      restore();
    }
  }
  function dispatch(message) {
    if (message?.t === 'hello' && message.v === 1) {
      client.ready = true;
      refresh();
      return;
    }
    if (!published || message?.revision !== published.revision) return;
    if (message.t === 'presented') {
      if (source.getWindow() !== published.window || published.window.isDestroyed()) return;
      const firstPresentation = !releaseWindow;
      acknowledged = published.revision;
      hide();
      presentSettings([...published.lookup.values()].some(record =>
        record.slot === 'settings' && record.enabled && record.visible) ? published.window : undefined);
      if (firstPresentation) console.info('Porthole: native menu presented');
    } else if (message.t === 'invoke' && acknowledged === published.revision) {
      const record = published.lookup.get(message.id);
      const window = source.getWindow();
      if (!record || !record.enabled || !record.visible || record.item.enabled === false ||
          record.item.visible === false || !window || window !== published.window || window.isDestroyed()) return;
      const item = record.item;
      try {
        if (typeof item.click === 'function') item.click({}, window, window.webContents);
      } catch (error) {
        console.warn('Porthole menu command failed', error?.name);
      }
      refresh();
    }
  }
  function accept(connection) {
    if (client) { connection.destroy(); return; }
    client = connection;
    let pending = '';
    connection.setEncoding('utf8');
    connection.on('data', chunk => {
      pending += chunk;
      if (pending.length > 65536) { connection.destroy(); return; }
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        try { dispatch(JSON.parse(line)); } catch {}
      }
    });
    connection.on('error', () => connection.destroy());
    connection.on('close', () => {
      if (client !== connection) return;
      restore();
      client = published = undefined;
      acknowledged = 0;
    });
  }
  return {
    publish(menu, getWindow, labels) {
      const slots = Object.fromEntries(['file', 'edit', 'view', 'window', 'help'].map(key => [labels[key], key]));
      if (!menu?.items || Object.keys(slots).length !== 5) return;
      source = {menu, getWindow, slots, about: labels.about, settings: labels.settings};
      if (!server) {
        try {
          const stale = fs.lstatSync(socketPath);
          if (!stale.isSocket() || stale.uid !== process.getuid()) return;
          fs.unlinkSync(socketPath);
        } catch (error) {
          if (error.code !== 'ENOENT') return;
        }
        server = listen(accept);
        server.on('error', () => { restore(); client?.destroy(); });
        server.listen(socketPath, () => {
          try { fs.chmodSync(socketPath, 0o600); } catch { server.close(); }
        });
        server.unref();
        timer = setInterval(refresh, 250);
        timer.unref();
      }
      refresh();
    },
    stop() {
      clearInterval(timer);
      restore();
      client?.destroy();
      server?.close();
    },
  };
}

module.exports = {createMenuBridge, accelerator};
let bridge;
module.exports.publish = (...args) => {
  bridge ??= createMenuBridge();
  bridge.publish(...args);
};

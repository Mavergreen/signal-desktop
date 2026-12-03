'use strict';

// The parent renderer keeps the settings component and its
// store. The child gets a DOM container, with no preload or Node integration.
const FRAME = 'porthole-signal-preferences';
const ENABLE = 'porthole:preferences-menu-ready';
const OPEN = 'porthole:preferences-open';
const MOUNTED = 'porthole:preferences-renderer-mounted';
const AUTHORIZE = 'porthole:preferences-authorize';
const FOCUS = 'porthole:preferences-focus';

function createMainBridge(ipcMain) {
  const armed = new WeakMap();
  const children = new WeakMap();
  const parents = new WeakMap();
  function authorize(parent) {
    armed.set(parent, Date.now() + 1500);
  }
  function readyParent(event) {
    const state = parents.get(event.sender);
    if (state?.enabled && event.senderFrame === event.sender.mainFrame && !state.parent.isDestroyed()) return state.parent;
  }
  ipcMain.handle(AUTHORIZE, event => {
    const parent = readyParent(event);
    if (!parent) return false;
    authorize(parent);
    return true;
  });
  function present(parent) {
    const child = parent && children.get(parent);
    if (!child || child.isDestroyed()) return false;
    if (child.isMinimized()) child.restore();
    child.show();
    child.focus();
    return true;
  }
  ipcMain.on(FOCUS, event => present(readyParent(event)));
  function update(state) {
    const enabled = state.rendererReady && state.menuReady;
    if (enabled === state.enabled || state.parent.isDestroyed()) return;
    state.enabled = enabled;
    state.parent.webContents.send(ENABLE, enabled);
    const child = children.get(state.parent);
    if (!enabled) {
      armed.delete(state.parent);
      if (child && !child.isDestroyed()) child.close();
    }
  }
  ipcMain.on(MOUNTED, (event, value) => {
    const state = parents.get(event.sender);
    if (!state || event.senderFrame !== event.sender.mainFrame || typeof value !== 'boolean') return;
    state.rendererReady = value;
    update(state);
  });
  return {
    track(parent) {
      const contents = parent.webContents;
      if (parents.has(contents)) return;
      const state = {parent, menuReady: false, rendererReady: false, enabled: false};
      parents.set(contents, state);
      contents.on('did-start-navigation', (_event, _url, sameDocument, mainFrame) => {
        if (sameDocument || !mainFrame) return;
        state.rendererReady = false;
        update(state);
        const child = children.get(parent);
        if (child && !child.isDestroyed()) child.close();
      });
    },
    isEnabled(parent) { return parents.get(parent.webContents)?.enabled === true; },
    ready(parent, value) {
      if (parent.isDestroyed()) return;
      const state = parents.get(parent.webContents);
      if (!state) return;
      state.menuReady = value === true;
      update(state);
    },
    open(parent) {
      if (present(parent)) return;
      parent.webContents.send(OPEN);
    },
    windowOptions(parent, request) {
      if (!this.isEnabled(parent) || request.url !== 'about:blank' || request.frameName !== FRAME) return null;
      const expiration = armed.get(parent);
      armed.delete(parent);
      if (!expiration || Date.now() > expiration) return null;
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          title: 'Signal Preferences', width: 740, height: 620, minWidth: 600, minHeight: 420,
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false, contextIsolation: true, sandbox: parent.webContents.getLastWebPreferences().sandbox, preload: undefined,
          },
        },
      };
    },
    opened(parent, child, details) {
      if (details.url !== 'about:blank' || details.frameName !== FRAME) return;
      child.setMenuBarVisibility(false);
      child.webContents.on('will-navigate', event => event.preventDefault());
      child.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
      children.set(parent, child);
      const closeWithParent = () => { if (!child.isDestroyed()) child.close(); };
      parent.once('closed', closeWithParent);
      child.once('closed', () => {
        parent.removeListener('closed', closeWithParent);
        if (children.get(parent) === child) children.delete(parent);
        if (!parent.isDestroyed() && parent.isVisible()) parent.focus();
      });
    },
  };
}

function createRendererBridge(window, openWindow = window.open.bind(window)) {
  let active = false;
  let connectedIPC;
  let mounted = false;
  function reportMounted() { connectedIPC?.send(MOUNTED, mounted); }
  let settingsStyle;
  let popup;
  let container;
  let location;
  let revision = 0;
  const observers = new Set();
  function changed() { revision++; for (const observer of observers) observer(); }
  const subscribe = listener => { observers.add(listener); return () => observers.delete(listener); };
  let observer;
  let openingTimer;
  let openingFailure;
  let routeRequest = 0;
  function ready(value) {
    if (active === (value === true)) return;
    active = value === true;
    if (active && !settingsStyle) {
      settingsStyle = window.document.createElement('style');
      settingsStyle.textContent = '.NavTabs__Item--Settings { display: none !important }';
      window.document.head.append(settingsStyle);
    } else if (!active && settingsStyle) {
      settingsStyle.remove();
      settingsStyle = undefined;
    }
    changed();
  }
  function fallBackToSettings() {
    ready(false);
    mounted = false;
    reportMounted();
    popup?.close();
  }
  function open(onUnavailable) {
    if (!active) return false;
    if (popup && !popup.closed) { connectedIPC?.send?.(FOCUS); return true; }
    popup = openWindow('about:blank', FRAME, 'width=740,height=620');
    if (!popup) return false;
    const document = popup.document;
    document.title = 'Signal Preferences';
    const base = document.createElement('base');
    base.href = window.document.baseURI;
    document.head.append(base);
    for (const sheet of window.document.querySelectorAll('link[rel="stylesheet"],style')) {
      document.head.append(document.importNode(sheet, true));
    }
    function syncTheme() {
      document.documentElement.className = window.document.documentElement.className;
      document.body.className = window.document.body.className;
      document.documentElement.dir = window.document.documentElement.dir;
    }
    syncTheme();
    observer = new window.MutationObserver(syncTheme);
    observer.observe(window.document.documentElement, {attributes: true});
    observer.observe(window.document.body, {attributes: true});
    container = document.createElement('div');
    container.className = 'NavTabs__Container';
    container.style.height = '100vh';
    document.body.append(container);
    openingFailure = onUnavailable;
    openingTimer = window.setTimeout(() => {
      const fallback = openingFailure;
      openingFailure = undefined;
      if (!container || container.childElementCount) return;
      container = location = undefined;
      fallBackToSettings();
      fallback?.();
    }, 1800);
    popup.addEventListener('pagehide', () => {
      window.clearTimeout(openingTimer);
      openingFailure = undefined;
      routeRequest++;
      observer.disconnect();
      popup = container = undefined;
      location = undefined;
      changed();
    }, {once: true});
    changed();
    return true;
  }
  return {
    ready,
    bindMainTransport(ipc) {
      connectedIPC = ipc;
      if (mounted) reportMounted();
    },
    reportRendererMounted(value) {
      mounted = value;
      reportMounted();
    },
    hideSettingsButton() { return active; },
    useRevision(useSyncExternalStore) { useSyncExternalStore(subscribe, () => revision); },
    locationOr(fallback) { return location ?? fallback; },
    routeContext(next, settingsTab) {
      return next?.tab === settingsTab ? container : undefined;
    },
    async route(next, settingsTab, expected, onUnavailable) {
      if (!active || next?.tab !== settingsTab) return false;
      // A Promise returned by Signal's navigation guard can finish after close.
      if (expected && expected !== container) return true;
      const request = ++routeRequest;
      if (!container) {
        try {
          const authorized = await connectedIPC?.invoke(AUTHORIZE);
          if (request !== routeRequest) return true;
          if (!authorized || !active) return false;
          if (!open(onUnavailable)) {
            fallBackToSettings();
            return false;
          }
        } catch {
          if (request !== routeRequest) return true;
          fallBackToSettings();
          return false;
        }
      }
      if (onUnavailable && !container.childElementCount) openingFailure = onUnavailable;
      location = next;
      changed();
      connectedIPC?.send?.(FOCUS);
      return true;
    },
    render(settingsPanel, renderSettings, createPortal) {
      if (!container || !location) return settingsPanel;
      return createPortal(renderSettings(), container);
    },
  };
}

module.exports = {FRAME, ENABLE, OPEN, MOUNTED, createMainBridge, createRendererBridge};

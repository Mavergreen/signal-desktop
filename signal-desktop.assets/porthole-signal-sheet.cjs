'use strict';

const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const REQUEST = 'porthole:timer-sheet';
const CANCEL = 'porthole:timer-sheet-cancel';
const UNAVAILABLE = {response: 2};
const MAX_BYTES = 262144;

function timerRequest(i18n, units, ranges, initialUnit, initialValue) {
  const prefix = 'icu:DisappearingTimeDialog__';
  return {
    title: i18n(prefix + 'title'),
    options: {
      message: i18n(prefix + 'body'),
      item_label: i18n(prefix + 'label--value'),
      group_label: i18n(prefix + 'label--units'),
      accept_label: i18n(prefix + 'set'),
      cancel_label: i18n('icu:cancel'),
      selected: [initialUnit, String(initialValue)],
      groups: units.map(unit => {
        const [start, end] = ranges.get(unit);
        const items = Array.from({length: end - start}, (_, index) => String(start + index));
        return [unit, i18n(prefix + unit), items.map(value => [value, value])];
      }),
    },
  };
}

function nativeTimerForm(request, owner) {
  const options = request.options;
  const [unit, count] = options.selected;
  const choices = entries => entries.map(([id, label]) => ({id, label}));
  return {
    kind: 'form', scope: 'window', owner, title: request.title, message: options.message,
    fields: [
      {id: 'count', type: 'choice', label: options.item_label, initial: count,
        depends_on: 'unit', invalidation: 'preserve_index',
        options_by_value: Object.fromEntries(options.groups.map(([id, , entries]) => [id, choices(entries)]))},
      {id: 'unit', type: 'choice', label: options.group_label, initial: unit,
        options: choices(options.groups)},
    ],
    actions: [
      {id: 'set', label: options.accept_label, default: true},
      {id: 'cancel', label: options.cancel_label, cancel: true},
    ],
  };
}

function timerFormReply(reply) {
  if (reply?.outcome === 'accepted' && reply.action_id === 'set') {
    return {response: 0, results: {selected: [reply.values?.unit, reply.values?.count]}};
  }
  return reply?.outcome === 'unavailable' ? UNAVAILABLE : {response: 1};
}

function readSelection(request, seconds, reply) {
  const choice = reply?.results?.selected;
  if (reply?.response !== 0 || !Array.isArray(choice) || choice.length !== 2) return undefined;
  const [unit, item] = choice;
  const group = request.options.groups.find(candidate => candidate[0] === unit);
  if (group?.[2].some(candidate => candidate[0] === item)) return Number(item) * seconds.get(unit);
  return undefined;
}

function createTimerSheet(ipc) {
  return function useTimerSheet(React, props, units, ranges, seconds, initialUnit, initialValue, duration) {
    const [useNative, setUseNative] = React.useState(true);
    React.useEffect(() => {
      const token = randomUUID();
      let current = true;
      let request;
      try {
        request = timerRequest(props.i18n, units, ranges, initialUnit, initialValue);
      } catch {
        setUseNative(false);
        return undefined;
      }
      ipc.invoke(REQUEST, token, request).then(reply => {
        if (!current) return;
        const selected = readSelection(request, seconds, reply);
        if (reply?.response === 1) props.onClose();
        else if (Number.isSafeInteger(selected)) {
          props.onSubmit(duration.fromSeconds(selected));
          props.onClose();
        } else if (reply?.response === 2) setUseNative(false);
        else props.onClose();
      }, () => { if (current) props.onClose(); });
      return () => {
        current = false;
        ipc.send(CANCEL, token);
      };
    }, []);
    return useNative;
  };
}

function installMain({ipcMain, BrowserWindow}) {
  const pending = new WeakMap();
  ipcMain.handle(REQUEST, (event, token, request) => {
    const owner = event.sender;
    if (event.senderFrame !== owner.mainFrame ||
        typeof token !== 'string' || !request || typeof request !== 'object') return UNAVAILABLE;
    if (pending.has(owner)) return {response: 1};
    const window = BrowserWindow.fromWebContents(owner);
    const handle = window?.getNativeWindowHandle();
    if (!handle || handle.length < 4) return UNAVAILABLE;
    const parent = 'x11:' + handle.readUInt32LE(0).toString(16);
    let form;
    try {
      form = nativeTimerForm(request, parent);
    } catch {
      return UNAVAILABLE;
    }
    if (process.env.PORTHOLE_NATIVE_UI === '0') return UNAVAILABLE;
    let active, cancelled = false;
    const cancel = () => { cancelled = true; active?.kill(); };
    const navigation = (_event, _url, sameDocument, mainFrame) => {
      if (mainFrame && !sameDocument) cancel();
    };
    pending.set(owner, {token, cancel});
    owner.once('destroyed', cancel);
    owner.on('did-start-navigation', navigation);

    function invoke(mode, payload) {
      const input = JSON.stringify(payload);
      if (Buffer.byteLength(input) > MAX_BYTES) return Promise.resolve({outcome: 'unavailable'});
      return new Promise(resolve => {
        const child = spawn('/usr/local/bin/porthole-file-dialog', [mode], {stdio: ['pipe', 'pipe', 'ignore']});
        active = child;
        const chunks = [];
        let size = 0, failedToLaunch = false;
        child.stdin.on('error', () => {});
        child.stdout.on('data', chunk => {
          size += chunk.length;
          if (size <= MAX_BYTES) chunks.push(chunk);
          else child.kill();
        });
        child.once('error', () => { failedToLaunch = true; });
        child.once('close', () => {
          active = undefined;
          if (failedToLaunch) { resolve({outcome: 'unavailable'}); return; }
          try {
            resolve(size <= MAX_BYTES ? JSON.parse(Buffer.concat(chunks)) : {outcome: 'cancelled'});
          } catch {
            resolve({outcome: 'cancelled'});
          }
        });
        child.stdin.end(input);
      });
    }

    return (async () => {
      try {
        const response = await invoke('--native-ui', form);
        if (cancelled) return {response: 1};
        // Older helpers return their original response 2 for an unknown mode.
        if (response?.outcome === 'unavailable' || response?.response === 2) {
          const legacy = await invoke('--select-pair', {parent, title: request.title, options: request.options});
          if (cancelled || legacy?.outcome === 'cancelled') return {response: 1};
          return [0, 1, 2].includes(legacy?.response) ? legacy :
            legacy?.outcome === 'unavailable' ? UNAVAILABLE : {response: 1};
        }
        return timerFormReply(response);
      } finally {
        pending.delete(owner);
        owner.removeListener('destroyed', cancel);
        owner.removeListener('did-start-navigation', navigation);
      }
    })();
  });
  ipcMain.on(CANCEL, (event, token) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const record = pending.get(event.sender);
    if (record?.token === token) record.cancel();
  });
}

module.exports = {timerRequest, readSelection, nativeTimerForm, timerFormReply, createTimerSheet, installMain};

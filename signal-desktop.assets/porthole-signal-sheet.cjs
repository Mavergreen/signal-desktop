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
        } else setUseNative(false);
      }, () => { if (current) setUseNative(false); });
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
    if (event.senderFrame !== owner.mainFrame || pending.has(owner) ||
        typeof token !== 'string' || !request || typeof request !== 'object') return UNAVAILABLE;
    const window = BrowserWindow.fromWebContents(owner);
    const handle = window?.getNativeWindowHandle();
    if (!handle || handle.length < 4) return UNAVAILABLE;
    const parent = 'x11:' + handle.readUInt32LE(0).toString(16);
    const input = JSON.stringify({parent, title: request.title, options: request.options});
    if (Buffer.byteLength(input) > MAX_BYTES) return UNAVAILABLE;

    return new Promise(resolve => {
      const process = spawn('/usr/local/bin/porthole-file-dialog', ['--select-pair'],
        {stdio: ['pipe', 'pipe', 'ignore']});
      const cancel = () => process.kill();
      const navigation = (_event, _url, sameDocument, mainFrame) => {
        if (mainFrame && !sameDocument) cancel();
      };
      pending.set(owner, {token, cancel});
      owner.once('destroyed', cancel);
      owner.on('did-start-navigation', navigation);
      const chunks = [];
      let size = 0;
      process.stdin.on('error', cancel);
      process.stdout.on('data', chunk => {
        size += chunk.length;
        if (size <= MAX_BYTES) chunks.push(chunk);
        else cancel();
      });
      process.once('error', () => {});
      process.once('close', code => {
        pending.delete(owner);
        owner.removeListener('destroyed', cancel);
        owner.removeListener('did-start-navigation', navigation);
        try {
          resolve(code === 0 && size <= MAX_BYTES ? JSON.parse(Buffer.concat(chunks)) : UNAVAILABLE);
        } catch {
          resolve(UNAVAILABLE);
        }
      });
      process.stdin.end(input);
    });
  });
  ipcMain.on(CANCEL, (event, token) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const record = pending.get(event.sender);
    if (record?.token === token) record.cancel();
  });
}

module.exports = {timerRequest, readSelection, createTimerSheet, installMain};

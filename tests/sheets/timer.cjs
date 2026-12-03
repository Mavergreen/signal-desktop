'use strict';
const assert = require('node:assert/strict');
const {timerRequest, readSelection, nativeTimerForm, timerFormReply} = require('../../signal-desktop.assets/porthole-signal-sheet.cjs');

const units = ['seconds', 'minutes', 'weeks'];
const ranges = new Map([['seconds', [1, 60]], ['minutes', [1, 60]], ['weeks', [1, 5]]]);
const scale = new Map([['seconds', 1], ['minutes', 60], ['weeks', 604800]]);
const request = timerRequest(name => name, units, ranges, 'minutes', 5);
assert.deepEqual(request.options.selected, ['minutes', '5']);
assert.equal(request.options.groups[0][2].length, 59);
assert.deepEqual(request.options.groups[2][2].at(-1), ['4','4']);
assert.equal(readSelection(request, scale, {response:0, results:{selected:['weeks','4']}}), 2419200);
assert.equal(readSelection(request, scale, {response:0, results:{selected:['weeks','5']}}), undefined);
assert.equal(readSelection(request, scale, {response:1, results:{}}), undefined);
const form = nativeTimerForm(request, 'x11:42');
assert.equal(form.owner, 'x11:42');
assert.deepEqual(form.fields.map(field => field.initial), ['5', 'minutes']);
assert.equal(form.fields[0].depends_on, 'unit');
assert.equal(form.fields[0].invalidation, 'preserve_index');
assert.deepEqual(form.fields[0].options_by_value.weeks.at(-1), {id:'4', label:'4'});
assert.deepEqual(timerFormReply({outcome:'accepted', action_id:'set', values:{unit:'weeks', count:'4'}}),
  {response:0, results:{selected:['weeks','4']}});
assert.deepEqual(timerFormReply({outcome:'cancelled'}), {response:1});
assert.deepEqual(timerFormReply({outcome:'unavailable'}), {response:2});
assert.deepEqual(timerFormReply({outcome:'unknown'}), {response:1});
const {patchMain} = require('../../signal-desktop.assets/patch-signal-sheet.cjs');
const upstream = '"use strict";\nmain();';
const injected = patchMain(upstream);
assert(injected.startsWith('"use strict";'));
assert(injected.includes('/usr/local/lib/porthole-native-ui/electron.cjs'));
assert.equal(patchMain(injected), injected);
const previouslyPatched = patchMain('"use strict";\n/* porthole-signal-sheet:1 */\nmain();');
assert(previouslyPatched.includes('/* porthole-electron-ui:1 */'));
assert.equal(previouslyPatched.match(/porthole-signal-sheet:1/g).length, 1);
console.log('PASS native timer choices use Signal ranges, preserve the initial value, and validate Set');

const {createTimerSheet} = require('../../signal-desktop.assets/porthole-signal-sheet.cjs');
async function exercise(reply, cancelInFlight = false) {
  const calls = [];
  let cleanup, respond;
  const props = {i18n: id => id, onClose: () => calls.push('close'), onSubmit: value => calls.push(value)};
  const ipc = {
    invoke: () => new Promise(resolve => { respond = resolve; }),
    send: () => calls.push('cancel'),
  };
  const React = {
    useState: value => [value, next => calls.push(next)],
    useEffect: effect => { cleanup = effect(); },
  };
  assert.equal(createTimerSheet(ipc)(React, props, units, ranges, scale, 'minutes', 5, {fromSeconds: value => value}), true);
  if (cancelInFlight) cleanup();
  respond(reply);
  await Promise.resolve();
  return calls;
}

(async () => {
  assert.deepEqual(await exercise({response:0, results:{selected:['minutes','5']}}), [300, 'close']);
  assert.deepEqual(await exercise({response:1}), ['close']);
  assert.deepEqual(await exercise({response:2}), [false]);
  assert.deepEqual(await exercise({response:0, results:{selected:['minutes','5']}}, true), ['cancel']);
  console.log('PASS Set submits once, Cancel dismisses, and an unavailable or late sheet is safe');
})().catch(error => { console.error(error); process.exitCode = 1; });

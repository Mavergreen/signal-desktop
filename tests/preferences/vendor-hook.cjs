'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {EventEmitter} = require('node:events');
const acorn = require('../../signal-desktop.assets/vendor/acorn.cjs');
const {readArchive, walk, literalText} = require('../../signal-desktop.assets/patch-signal-replies.cjs');
const {patchPreload} = require('../../signal-desktop.assets/patch-signal-preferences.cjs');

const {header, content} = readArchive(fs.readFileSync(process.argv[2]));
const file = header.files.bundles.files.preload.files['main.js'];
const source = patchPreload(content.subarray(Number(file.offset), Number(file.offset) + file.size).toString());
const tree = acorn.parse(source, {ecmaVersion: 'latest', allowReturnOutsideFunction: true});
const components = [];
walk(tree, node => {
  if (node.type !== 'FunctionDeclaration' || node.params[0]?.type !== 'ObjectPattern') return;
  if (node.params[0].properties.some(prop => prop.key?.name === 'renderSettingsTab') &&
      node.params[0].properties.some(prop => prop.key?.name === 'selectedNavTab')) components.push(node);
});
assert.equal(components.length, 1);
const {params, body} = components[0];
const [subscription, mounted] = body.body;
const reactBinding = subscription.expression.expression.arguments[0].object.name;
const events = [];
const script = '(' + source.slice(params[0].start, params[0].end) + ') => {' +
  source.slice(subscription.start, mounted.end) + '}';
const run = vm.runInNewContext(script, {
  [reactBinding]: {useSyncExternalStore() {}, useEffect(effect) { effect()(); }},
  __portholePreferences: {
    useRevision(hook) { assert.equal(typeof hook, 'function'); },
    reportRendererMounted(value) { events.push(value); },
  },
});
run({renderSettingsTab() {}, selectedNavTab: 'chats'});
assert.deepEqual(events, [true, false]);
const root = body.body.find(node => node.type === 'ReturnStatement').argument;
const children = root.arguments[1].properties.find(prop => prop.key.name === 'children').value.elements;
assert.equal(children.length, 2, 'the detached Preferences portal must be outside the tab collection');
assert.match(source.slice(children[1].start, children[1].end), /portholePreferences.*render/);

console.log('PASS actual vendor navigation component mounts and unmounts with its original local bindings');

function findSelect(name) {
  let displayName, binding, component;
  walk(tree, node => {
    if (node.type === 'AssignmentExpression' && literalText(node.right) === name) displayName = node.left.name;
  });
  assert.ok(displayName, name);
  walk(tree, node => {
    if (node.type === 'AssignmentExpression' && node.left.property?.name === 'displayName' &&
        node.right.name === displayName) binding = node.left.object.name;
  });
  walk(tree, node => {
    if (node.type === 'AssignmentExpression' && node.left.name === binding) component = node.right;
  });
  assert.ok(component, name);
  return {displayName, component};
}

const select = findSelect('SelectPortal');
const componentText = source.slice(select.component.start, select.component.end);
const returned = select.component.body.body.find(node => node.type === 'ReturnStatement').argument;
const nested = returned.arguments[1].properties.find(prop => prop.key.name === 'children').value;
const jsx = returned.callee.expressions.at(-1).object.name;
const contextCall = /const __portholeSelectContainer=(\w+)\(/.exec(componentText);
assert.ok(contextCall, 'Select dropdown follows the trigger window');
const mainBody = {}, preferencesBody = {}, explicitBody = {};
let trigger = {ownerDocument: {body: preferencesBody}};
const runSelect = vm.runInNewContext(componentText, {
  [jsx]: {jsx: (component, props) => ({component, props})},
  [select.displayName]: 'SelectPortal',
  [returned.arguments[0].name]: 'SelectProvider',
  [nested.arguments[0].name]: 'Portal',
  [contextCall[1]]: () => ({trigger}),
});
assert.equal(runSelect({}).props.children.props.container, preferencesBody);
assert.equal(runSelect({container: explicitBody}).props.children.props.container, explicitBody);
trigger = {ownerDocument: {body: mainBody}};
assert.equal(runSelect({}).props.children.props.container, mainBody);
console.log('PASS actual vendor Select portal targets the window containing its trigger');

const navigation = [];
walk(tree, (node, parents) => {
  if (node.type === 'VariableDeclarator' && node.id.name === '__portholeDestination') {
    navigation.push(parents.findLast(parent => parent.type === 'ArrowFunctionExpression' && parent.async));
  }
});
assert.equal(navigation.length, 1, 'Settings routing is installed once in the common async navigation action');
const navigationBody = navigation[0].body.body;
const guardIndex = navigationBody.findIndex(node => node.type === 'IfStatement' &&
  /shouldCancelNavigation/.test(source.slice(node.test.start, node.test.end)));
const portalIndex = navigationBody.findIndex(node => node.type === 'IfStatement' &&
  /await .*\.route\(/.test(source.slice(node.test.start, node.test.end)));
assert(guardIndex >= 0 && portalIndex > guardIndex, 'the vendor navigation guard still runs before opening Preferences');
assert.match(source.slice(navigationBody[portalIndex + 1].start, navigationBody[portalIndex + 1].end), /selectedLocation:/,
  'the original in-window dispatch remains the fallback');
console.log('PASS installed navigation hook redirects only after the vendor guard');

const wrappers = [];
const openListeners = [];
walk(tree, node => {
  if (node.type === 'Property' && node.key.name === 'onOpenSettingsTab' &&
      node.value.body?.type === 'CallExpression' && node.value.body.callee.type === 'Identifier' &&
      literalText(node.value.body.arguments[0]) === 'open-settings-tab') wrappers.push(node.value);
  if (node.type === 'CallExpression' && literalText(node.arguments[0]) === 'porthole:preferences-open' &&
      node.callee.property?.name === 'on') openListeners.push(node);
});
assert.equal(openListeners.length, 1);
if (wrappers.length) {
  assert.equal(wrappers.length, 1);
  const [wrapper] = wrappers;
  const [open] = openListeners;
  const transport = open.callee.object;
  const ipc = new EventEmitter();
  const subscribe = vm.runInNewContext(source.slice(wrapper.start, wrapper.end), {
    [wrapper.body.callee.name](channel, listener) {
      ipc.on(channel, listener);
      return () => ipc.removeListener(channel, listener);
    },
  });
  const handler = open.arguments[1];
  const relay = vm.runInNewContext(source.slice(handler.start, handler.end), {
    [transport.object.name]: {[transport.property.name]: ipc},
  });
  let navigations = 0;
  const unsubscribe = subscribe(() => navigations++);
  ipc.emit('open-settings-tab', {});
  relay({});
  assert.equal(navigations, 2, 'the detached command must invoke the original Settings callback');
  unsubscribe();
  relay({});
  assert.equal(navigations, 2, 'the detached command respects the original unsubscribe');
  console.log('PASS detached and built-in Settings dispatch through the same vendor listener');
}

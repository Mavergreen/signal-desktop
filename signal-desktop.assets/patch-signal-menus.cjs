'use strict';

const acorn = require('./vendor/acorn.cjs');
const {walk, property, literalText, patchArchive} = require('./patch-signal-replies.cjs');
const MARKER = '/* porthole-signal-menus:1 */';
const MODULE = '/usr/local/share/porthole/preset-assets/porthole-signal-menus.cjs';

function patchSource(source) {
  if (source.includes(MARKER)) return source;
  const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'});
  const candidates = [];
  walk(ast, (node, parents) => {
    if (node.type !== 'CallExpression' || property(node.callee) !== 'setApplicationMenu' ||
        node.arguments.length !== 1 || node.arguments[0].type !== 'Identifier') return;
    const fn = parents.findLast(parent => parent.type === 'FunctionDeclaration');
    if (!fn) return;
    const declarations = new Map();
    const windows = [];
    walk(fn.body, item => {
      if (item.type === 'VariableDeclarator' && item.id.type === 'Identifier') declarations.set(item.id.name, item.init);
      if (item.type === 'CallExpression' && property(item.callee) === 'send' &&
          literalText(item.arguments[0]) === 'window:set-menu-options' &&
          property(item.callee.object) === 'webContents' && item.callee.object.object.type === 'Identifier') {
        windows.push(item.callee.object.object.name);
      }
    });
    const menu = declarations.get(node.arguments[0].name);
    if (menu?.type !== 'CallExpression' || property(menu.callee) !== 'buildFromTemplate' ||
        menu.callee.object.type !== 'MemberExpression' ||
        source.slice(menu.callee.object.start, menu.callee.object.end) !== source.slice(node.callee.object.start, node.callee.object.end)) return;
    const template = declarations.get(menu.arguments[0]?.name);
    const i18n = template?.arguments?.[1];
    if (windows.length !== 1 || template?.type !== 'CallExpression' || property(i18n) !== 'i18n' || i18n.type !== 'MemberExpression') return;
    candidates.push({node, window: windows[0], i18n});
  });
  if (candidates.length !== 1) throw Error('Unsupported Signal main menu');
  const {node, window, i18n} = candidates[0];
  const messages = {file:'mainMenuFile', edit:'mainMenuEdit', view:'mainMenuView', window:'mainMenuWindow',
    help:'mainMenuHelp', about:'aboutSignalDesktop', settings:'mainMenuSettings'};
  const labelCode = Object.entries(messages).map(([key, value]) => `${key}:i18n("icu:${value}")`).join(',');
  const hook = `,${MARKER}(()=>{try{const i18n=${source.slice(i18n.start,i18n.end)};require(${JSON.stringify(MODULE)}).publish(${node.arguments[0].name},()=>${window},{${labelCode}})}catch{}})()`;
  const patched = source.slice(0, node.end) + hook + source.slice(node.end);
  acorn.parse(patched, {ecmaVersion: 'latest', sourceType: 'script'});
  return patched;
}

module.exports = {patchSource};
if (require.main === module) {
  const file = process.argv[2] || '/opt/Signal/resources/app.asar';
  const enabled = patchArchive(file, patchSource, ['bundles', 'main.js']);
  console.log(enabled ? 'Signal native menus: feature contract passed' : 'Signal native menus unavailable: Linux menu retained');
}

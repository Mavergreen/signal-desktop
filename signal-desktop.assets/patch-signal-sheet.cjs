'use strict';

const acorn = require('./vendor/acorn.cjs');
const {literalText, patchArchive, property, walk} = require('./patch-signal-replies.cjs');
const MODULE = '/usr/local/share/porthole/preset-assets/porthole-signal-sheet.cjs';
const MARKER = '/* porthole-signal-sheet:1 */';
const HOOK = '__portholeTimerSheet';
const ELECTRON_ADAPTER = '/usr/local/lib/porthole-native-ui/electron.cjs';
const ELECTRON_MARKER = '/* porthole-electron-ui:1 */';

const parse = source => acorn.parse(source, {ecmaVersion: 'latest', allowReturnOutsideFunction: true});
const callee = call => call.callee?.type === 'SequenceExpression' ? call.callee.expressions.at(-1) : call.callee;

function patchPreload(source) {
  if (source.includes(MARKER)) return source;
  const matches = [];
  walk(parse(source), (node, parents) => {
    if (literalText(node) === 'icu:DisappearingTimeDialog__title') matches.push(parents);
  });
  const parents = matches.length === 1 ? matches[0] : undefined;
  const component = parents?.findLast(node => node.type === 'FunctionDeclaration');
  const scope = parents?.find(node => node.type === 'FunctionExpression' && node.params.some(param => param.name === 'require'));
  if (!scope || component?.params[0]?.type !== 'Identifier') throw Error('Unsupported timer component');
  const snippet = node => source.slice(node.start, node.end);
  const loop = component.body.body.find(node => node.type === 'ForOfStatement');
  const returned = component.body.body.find(node => node.type === 'ReturnStatement');
  const declarations = component.body.body.filter(node => node.type === 'VariableDeclaration')
    .flatMap(node => node.declarations);
  const states = declarations.filter(node => property(callee(node.init ?? {})) === 'useState');
  const range = declarations.find(node => node.init?.type === 'LogicalExpression' &&
    property(callee(node.init.left)) === 'get' && node.init.right.type === 'ArrayExpression');
  const conversions = [], increments = [];
  if (loop) walk(loop.body, node => { if (property(callee(node)) === 'get') increments.push(callee(node).object); });
  if (returned) walk(returned, node => { if (property(callee(node)) === 'fromSeconds') conversions.push(callee(node).object); });
  if (!returned || !range || !loop || states.length !== 2 || increments.length !== 1 || conversions.length !== 1 ||
      !states.every(node => node.init.arguments[0]?.type === 'Identifier')) throw Error('Unsupported timer selectors');
  const react = callee(states[0].init).object;
  const bindings = [react, component.params[0], loop.right, callee(range.init.left).object,
    increments[0], states[1].init.arguments[0], states[0].init.arguments[0], conversions[0]];
  const edits = [
    [scope.body.start + 1, `\n${MARKER}\nlet ${HOOK};try{${HOOK}=require(${JSON.stringify(MODULE)}).createTimerSheet(require("electron").ipcRenderer)}catch{}\n`],
    [returned.start, `if(${HOOK}?.(${bindings.map(snippet).join(',')}))return null;`],
  ];
  for (const [start, value] of edits.sort((a, b) => b[0] - a[0])) {
    source = source.slice(0, start) + value + source.slice(start);
  }
  parse(source);
  return source;
}

function patchMain(source) {
  let added = '\n';
  if (!source.includes(MARKER))
    added += `${MARKER}\ntry{require(${JSON.stringify(MODULE)}).installMain(require("electron"))}catch{}\n`;
  if (!source.includes(ELECTRON_MARKER))
    added += `${ELECTRON_MARKER}\ntry{require(${JSON.stringify(ELECTRON_ADAPTER)}).install(require("electron"))}catch{}\n`;
  if (added === '\n') return source;
  // Keep the original directive prologue.
  const directives = parse(source).body.filter((node, index, body) => node.directive && body.slice(0, index).every(before => before.directive));
  const after = directives.at(-1)?.end ?? 0;
  const result = source.slice(0, after) + added + source.slice(after);
  parse(result);
  return result;
}

module.exports = {patchMain, patchPreload};
if (require.main === module) {
  const file = process.argv[2] ?? '/opt/Signal/resources/app.asar';
  const enabled = patchArchive(file, patchMain, ['bundles', 'main.js']) && patchArchive(file, patchPreload);
  console.log(enabled ? 'Signal native timer sheet: feature contract passed' :
    'Signal native timer sheet unavailable: built-in dialog retained');
}

'use strict';

const acorn = require('./vendor/acorn.cjs');
const {patchArchive, property, walk} = require('./patch-signal-replies.cjs');
const MODULE = '/usr/local/share/porthole/preset-assets/porthole-signal-camera.cjs';
const MARKER = '/* porthole-signal-camera:1 */';
const RECOVERY = '__portholeCameraRecovery';

function patchSource(source) {
  if (source.includes(MARKER)) return source;
  const parse = code => acorn.parse(code, {ecmaVersion: 'latest', allowReturnOutsideFunction: true});
  const candidates = [];
  walk(parse(source), (node, parents) => {
    if (node.type !== 'ClassExpression' && node.type !== 'ClassDeclaration') return;
    const methods = new Map(node.body.body.filter(member => member.type === 'MethodDefinition')
      .map(method => [method.key.name, method.value]));
    if (!['startCapturing', 'stopCapturing', 'spawnSender', 'updateLocalPreviewSourceObject']
      .every(name => methods.has(name))) return;
    candidates.push({methods, parents});
  });
  if (candidates.length !== 1) throw Error('Unsupported Signal camera capturer');
  const {methods, parents} = candidates[0];
  const scope = parents.find(node => node.type === 'FunctionExpression' && node.params.some(param => param.name === 'require'));
  const start = methods.get('startCapturing');
  const captures = [];
  walk(start.body, node => {
    if (node.type === 'SequenceExpression' && node.expressions.some(expr =>
      expr.type === 'AssignmentExpression' && expr.left.object?.type === 'ThisExpression' &&
      property(expr.left) === 'mediaStream' && expr.right.type === 'Identifier')) {
      captures.push(node.expressions.find(expr => property(expr.left) === 'mediaStream'));
    }
  });
  if (!scope || start.params[0]?.type !== 'Identifier' || captures.length !== 1) {
    throw Error('Unsupported Signal camera capture lifecycle');
  }
  const [capture] = captures;
  const edits = [
    [scope.body.start + 1, `\n${MARKER}\nlet ${RECOVERY};try{${RECOVERY}=require(${JSON.stringify(MODULE)}).getRecovery(window)}catch{}\n`],
    [capture.end, `,${RECOVERY}?.watch(this,${capture.right.name},${start.params[0].name})`],
    [methods.get('stopCapturing').body.start + 1, `${RECOVERY}?.stop(this);`],
    [methods.get('updateLocalPreviewSourceObject').body.start + 1, `${RECOVERY}?.updatePreview(this);`],
  ];
  for (const [position, insertion] of edits.sort((a, b) => b[0] - a[0])) {
    source = source.slice(0, position) + insertion + source.slice(position);
  }
  parse(source);
  return source;
}

module.exports = {patchSource};
if (require.main === module) {
  const enabled = patchArchive(process.argv[2] ?? '/opt/Signal/resources/app.asar', patchSource);
  console.log(enabled ? 'Signal camera recovery: feature contract passed' :
    'Signal camera recovery unavailable: built-in capture retained');
}

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const acorn = require('./vendor/acorn.cjs');
const {walk, literalText, property, patchArchive} = require('./patch-signal-replies.cjs');
const MARKER = '/* porthole-signal-preferences:1 */';
const MODULE = '/usr/local/share/porthole/preset-assets/porthole-signal-preferences.cjs';
const STATE = 'globalThis.__portholePreferences';
const text = (node, source) => source.slice(node.start, node.end);
const parse = source => acorn.parse(source, {ecmaVersion:'latest', allowReturnOutsideFunction:true});
function one(nodes) {
  if (nodes.length !== 1) throw Error('Unsupported or ambiguous Signal Preferences hook');
  return nodes[0];
}
function edits(source, changes) {
  let result = source;
  for (const [start, end, value] of changes.sort((a,b)=>b[0]-a[0])) {
    result = result.slice(0,start)+value+result.slice(end);
  }
  parse(result);
  return result;
}
const key = prop => prop.key?.name ?? prop.key?.value;
const field = (object, name) => object?.properties?.find(prop => key(prop) === name)?.value;
const hasText = (tree, value) => {
  let found = false;
  walk(tree, node => { if (literalText(node) === value) found = true; });
  return found;
};

function patchMain(source) {
  if (source.includes(MARKER)) return source;
  const handlers = [], settings = [];
  walk(parse(source), (node, parents) => {
    if (node.type === 'CallExpression' && property(node.callee) === 'setWindowOpenHandler' &&
        property(node.callee.object) === 'webContents' && node.arguments.length === 1 &&
        hasText(node.arguments[0], 'deny')) {
      const owner = node.callee.object.object;
      if (owner.type === 'Identifier' && parents.some(p => p.type === 'FunctionDeclaration' && p.params[0]?.name === owner.name)) handlers.push(node);
    }
    if (node.type === 'MethodDefinition' && key(node) === 'openSettingsTab' && hasText(node, 'open-settings-tab')) settings.push(node);
  });
  const handler = one(handlers), method = one(settings);
  const owner = text(handler.callee.object.object, source);
  const original = text(handler.arguments[0], source);
  const receiver = [];
  walk(method.value.body, node => {
    if (node.type === 'CallExpression' && property(node.callee) === 'send' &&
        literalText(node.arguments[0]) === 'open-settings-tab' && property(node.callee.object) === 'webContents') {
      receiver.push(text(node.callee.object.object, source));
    }
  });
  const parent = one(receiver);
  return edits(source, [
    [handler.arguments[0].start,handler.arguments[0].end,
      `details=>${STATE}?.windowOptions(${owner},details)??(${original})(details)`],
    [handler.end,handler.end,
      `,${STATE}?.track(${owner}),${owner}.webContents.on("did-create-window",(child,details)=>${STATE}?.opened(${owner},child,details))`],
    [method.value.body.start+1,method.value.body.start+1,
      `if(${parent} && ${STATE}?.isEnabled(${parent})){ ${STATE}.open(${parent});return; }`],
    [0,0,`${MARKER}\ntry{${STATE}=require(${JSON.stringify(MODULE)}).createMainBridge(require("electron").ipcMain)}catch{}\n`],
  ]);
}

function patchSelectPortal(source) {
  if (source.includes('__portholeSelectContainer')) return source;
  const names = new Map(), declarations = new Map(), displays = [];
  walk(parse(source), node => {
    const binding = node.type === 'VariableDeclarator' ? node.id : node.type === 'AssignmentExpression' ? node.left : null;
    const value = node.type === 'VariableDeclarator' ? node.init : node.right;
    if (binding?.type === 'Identifier' && value) {
      declarations.set(binding.name, value);
      const name = literalText(value);
      if (name === 'SelectPortal' || name === 'SelectContent') names.set(name, binding.name);
    }
    if (node.type === 'AssignmentExpression' && property(node.left) === 'displayName') displays.push(node);
  });
  function select(name) {
    const display = one(displays.filter(node => node.right.type === 'Identifier' && node.right.name === names.get(name)));
    return declarations.get(display.left.object.name);
  }
  const content = select('SelectContent').arguments?.[0];
  const getters = [];
  walk(content, node => {
    if (node.type === 'MemberExpression' && property(node) === 'open') getters.push(node.object.name);
  });
  const openedContext = one(getters);
  const bindings = [];
  walk(content, node => {
    if (node.type === 'VariableDeclarator' && node.id.name === openedContext &&
        node.init?.type === 'CallExpression' && property(node.init.arguments[1]) === '__scopeSelect') bindings.push(node.init.callee);
  });
  const getter = one(bindings);
  const portal = select('SelectPortal');
  const spread = [];
  walk(portal.body, node => {
    if (node.type === 'ObjectExpression' && field(node, 'asChild') &&
        node.properties.some(prop => prop.type === 'SpreadElement')) spread.push(node);
  });
  const props = one(spread);
  const returned = one(portal.body.body.filter(node => node.type === 'ReturnStatement'));
  return edits(source, [
    [returned.start, returned.start, `const __portholeSelectContainer=${text(getter,source)}(${names.get('SelectPortal')},${text(portal.params[0],source)}.__scopeSelect).trigger?.ownerDocument?.body;`],
    [props.start + 1, props.start + 1, 'container:__portholeSelectContainer,'],
  ]);
}

function detachedSettingsRoute(next, settings, dispatch) {
  return `if(${next}.tab===${settings} && await ${STATE}?.route(${next},${settings},__portholeDestination,()=>{${dispatch}}))return;`;
}

function patchPreload(source) {
  if (source.includes(MARKER)) return source;
  source = patchSelectPortal(source);
  const buttons=[], panels=[], portalCalls=[], renderers=[], ipc=[], routes=[];
  walk(parse(source),(node,parents)=>{
    if (node.type === 'FunctionDeclaration' && hasText(node,'Preferences/makeSyncRequest: We are primary device; no sync requests!')) renderers.push(node);
    if (node.type !== 'CallExpression') return;
    if (property(node.callee) === 'createPortal' && node.callee.object?.type === 'Identifier') portalCalls.push({node,parents});
    if (property(node.callee) === 'on' && property(node.callee.object) === 'ipcRenderer' &&
        literalText(node.arguments[0]) === 'open-settings-tab') ipc.push(node);
    if (property(node.callee) === 'shouldCancelNavigation' &&
        field(node.arguments[0],'existingLocation') && field(node.arguments[0],'newLocation')) {
      const fn = parents.findLast(p=>p.type==='FunctionDeclaration');
      if (fn && text(fn,source).includes('Canceling navigation') &&
          text(fn,source).includes('changeLocation/')) routes.push({node,fn});
    }
    const props=node.arguments[1];
    if (literalText(field(props,'navTabClassName')) === 'NavTabs__Item--Settings') buttons.push({node,parents});
    if (literalText(field(props,'className')) === 'NavTabs__TabPanel' && property(field(props,'id')) === 'Settings') panels.push({node,props});
  });
  const {node:button,parents}=one(buttons), {node:panel,props}=one(panels);
  const settings=field(props,'id'), children=field(props,'children');
  const component=parents.findLast(n=>n.type==='FunctionDeclaration');
  const scope=parents.find(n=>n.type==='FunctionExpression' && n.params.some(arg=>arg.name==='require'));
  const portal=portalCalls.find(({parents:p})=>p.includes(scope));
  const renderer=one(renderers), react=[], location=[];
  walk(renderer,(node,ancestors)=>{
    if(node.type==='MemberExpression' && property(node)==='useEffect' && node.object.type==='Identifier') react.push(node.object.name);
    if(node.type==='IfStatement' && node.test.type==='BinaryExpression' && property(node.test.left)==='tab' &&
       text(node.test.right,source)===text(settings,source)) {
      const binding=node.test.left.object.name;
      walk(renderer, decl=>{
        if(decl.type==='VariableDeclarator' && decl.id.name===binding && decl.init?.type==='CallExpression') location.push(decl.init);
      });
    }
  });
  if(!scope || !component || !portal || !children || !react.length || new Set(react).size!==1) throw Error('Unsupported Signal renderer');
  const hook=`${react[0]}.useSyncExternalStore`, selector=one(location);
  const {node:route,fn}=one(routes);
  const next=field(route.arguments[0],'newLocation'), previous=field(route.arguments[0],'existingLocation');
  const thunk=fn.body.body.find(n=>n.type==='ReturnStatement')?.argument?.body;
  const dispatch=thunk?.body?.at(-1);
  if (!dispatch || dispatch.type!=='ExpressionStatement' || !text(dispatch,source).includes('selectedLocation:')) throw Error('Unsupported Signal navigation dispatch');
  const transport=one(ipc), ipcObject=text(transport.callee.object,source);
  const settingsCode=text(settings,source), render=text(children,source);
  const tabs = one(component.body.body.filter(node => node.type === 'ReturnStatement' &&
    node.argument.start < panel.start && node.argument.end > panel.end)).argument;
  const factory = panel.callee.type === 'SequenceExpression' ? panel.callee.expressions.at(-1) : panel.callee;
  if (property(factory) !== 'jsx' || factory.object.type !== 'Identifier') throw Error('Unsupported Signal JSX factory');
  const jsx = factory.object.name;
  // React Aria evaluates the tab collection separately from its visible tree.
  // Mount the detached portal beside the collection, once per actual NavTabs.
  const portalCall = [STATE, '?.render(null,', render, ',', text(portal.node.callee,source), ')'].join('');
  const init=`
${MARKER}
try{${STATE}=require(${JSON.stringify(MODULE)}).createRendererBridge(window)}catch{}
`;
  const open = `()=>window.Whisper?.events.emit("openSettingsTab")`;
  return edits(source,[
    [scope.body.start+1,scope.body.start+1,init],
    [component.body.start+1,component.body.start+1,`${STATE}?.useRevision(${hook});${react[0]}.useEffect(()=>{if(!${STATE})return;${STATE}.reportRendererMounted(true);return()=>${STATE}.reportRendererMounted(false)},[]);`],
    [renderer.body.start+1,renderer.body.start+1,`${STATE}?.useRevision(${hook});`],
    [selector.start,selector.end,`((value)=>${STATE}?.locationOr(value)??value)(${text(selector,source)})`],
    [previous.start,previous.end,`(${text(next,source)}.tab===${settingsCode}?${STATE}?.locationOr(${text(previous,source)})??${text(previous,source)}:${text(previous,source)})`],
    [thunk.start+1,thunk.start+1,`const __portholeDestination=${STATE}?.routeContext(${text(next,source)},${settingsCode});`],
    [dispatch.start,dispatch.start,detachedSettingsRoute(text(next,source),settingsCode,text(dispatch,source))],
    [button.start,button.end,`(${STATE}?.hideSettingsButton()?null:${text(button,source)})`],
    [tabs.start,tabs.start,'(0,'+jsx+'.jsxs)('+jsx+'.Fragment,{children:['],
    [tabs.end,tabs.end,','+portalCall+']})'],
    [transport.end,transport.end,`,${STATE}?.bindMainTransport(${ipcObject}),${ipcObject}.on("porthole:preferences-menu-ready",(_,enabled)=>${STATE}?.ready(enabled)),${ipcObject}.on("porthole:preferences-open",${open})`],
  ]);
}
// Both hooks must pass before replacing the archive used by Signal.
function install(file) {
  let temporary;
  try {
    temporary = fs.mkdtempSync(path.join(path.dirname(file), '.porthole-preferences-'));
    const staged = path.join(temporary, path.basename(file));
    fs.copyFileSync(file, staged);
    if (!patchArchive(staged, patchMain, ['bundles', 'main.js']) ||
        !patchArchive(staged, patchPreload)) return false;
    fs.renameSync(staged, file);
    return true;
  } catch {
    return false;
  } finally {
    if (temporary) fs.rmSync(temporary, {recursive: true, force: true});
  }
}

module.exports = {patchMain, patchPreload, install};
if (require.main === module) {
  const enabled = install(process.argv[2] ?? '/opt/Signal/resources/app.asar');
  console.log(enabled ? 'Signal Preferences: feature contract passed' :
    'Separate Signal Preferences unavailable: built-in Settings retained');
}

'use strict';
// Build-time only. Parse the installed application; no version or minified-name allowlist.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const acorn = require('./vendor/acorn.cjs');
const MARKER = '/* porthole-signal-replies:2 */';
const MODULE = '/usr/local/share/porthole/preset-assets/porthole-signal-replies.cjs';
function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit, parents.concat(node));
    else if (value && typeof value === 'object') walk(value, visit, parents.concat(node));
  }
}
function literalText(node) { return node?.type === 'Literal' ? node.value : (node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined); }
function property(node) { return node?.computed ? node.property?.value : node?.property?.name; }
function key(node) { return node?.key?.name ?? node?.key?.value; }
function contains(node, predicate) { let yes = false; walk(node, n => { if (predicate(n)) yes = true; }); return yes; }
function only(items, label) {
  if (items.length !== 1) throw Error('Unsupported or ambiguous Signal feature: ' + label);
  return items[0];
}
function objectPattern(node) { return node?.type === 'AssignmentPattern' ? node.left : node; }
function patternKeys(node) { return (objectPattern(node)?.properties ?? []).map(key); }
function analyze(source) {
  let tree;
  try { tree = acorn.parse(source, {ecmaVersion:'latest', sourceType:'script', allowReturnOutsideFunction:true}); }
  catch { throw Error('Unsupported Signal JavaScript syntax'); }
  const checks = [], notifications = [], queues = [], beforeSends = [];
  walk(tree, (node, parents) => {
    if (literalText(node) === 'withPreSendChecks: No conversation found') {
      const fn = [...parents].reverse().find(n => n.type === 'FunctionDeclaration');
      if (fn?.async && fn.params.length === 4 && fn.params.every(p => p.type === 'Identifier')) checks.push({fn, parents});
    }
    if (node.type === 'MethodDefinition' && key(node) === 'rawNotify' &&
        contains(node, n => literalText(n) === 'NotificationService: showing a notification')) {
      notifications.push({node, parents});
    }
    if (node.type === 'MethodDefinition' && key(node) === 'enqueueMessageForSend') queues.push(node);
    if (node.type === 'MethodDefinition' && key(node) === 'beforeMessageSend') beforeSends.push(node);
  });
  const pre = only(checks, 'normal pre-send checks');
  const [id, options, dispatch, proceed] = pre.fn.params.map(p => p.name);
  if (!contains(pre.fn.body, n => n.type === 'AwaitExpression' && n.argument.type === 'CallExpression' && n.argument.callee.name === proceed) ||
      !contains(pre.fn.body, n => n.type === 'MemberExpression' && property(n) === 'get' && n.object.type === 'MemberExpression' && property(n.object) === 'ConversationController') ||
      !contains(pre.fn.body, n => n.type === 'TryStatement' && n.finalizer)) {
    throw Error('Unsupported Signal pre-send check contract');
  }
  const lookups=[];
  walk(pre.fn.body,n=>{
    if(n.type==='VariableDeclarator'&&n.id.type==='Identifier'&&n.init?.type==='CallExpression'&&
      n.init.callee.object?.type==='MemberExpression'&&property(n.init.callee.object)==='ConversationController'&&
      n.init.callee.object.object.name==='window'&&property(n.init.callee)==='get')lookups.push(n);
  });
  const lookup=only(lookups,'exact conversation lookup');
  if(lookup.init.arguments.length!==1||lookup.init.arguments[0].name!==id)throw Error('Unsupported Signal conversation identity contract');
  const modelBinding=lookup.id.name;
  const modelAttributes=n=>n?.type==='MemberExpression'&&n.object.name===modelBinding&&property(n)==='attributes';
  const isReturn = node => contains(node, n => n.type === 'ReturnStatement');
  const isDispatch = node => contains(node, n => n.type === 'CallExpression' && n.callee.name === dispatch);
  const verificationGuard = node => node.type === 'IfStatement' && node.test.type === 'UnaryExpression' &&
    node.test.operator === '!' && node.test.argument.type === 'AwaitExpression' && isReturn(node.consequent);
  let messageBinding, attachmentBinding;
  walk(pre.fn.body, n => {
    if (n.type !== 'VariableDeclarator') return;
    if (n.init?.name === options && n.id.type === 'ObjectPattern') {
      const field=n.id.properties.find(p=>key(p)==='message');
      if (field?.value.type==='Identifier') messageBinding=field.value.name;
    }
    if (n.id.type === 'Identifier' && n.init?.type === 'LogicalExpression' && n.init.operator === '??' &&
        n.init.left.type === 'MemberExpression' && n.init.left.object.name === options && property(n.init.left)==='draftAttachments') attachmentBinding=n.id.name;
  });
  const outer=only(pre.fn.body.body.filter(n=>n.type==='TryStatement'&&n.finalizer&&isDispatch(n.finalizer)), 'send-check control flow');
  const statements=outer.block.body;
  const verificationIndex=statements.findIndex(n=>n.type==='TryStatement'&&n.handler&&
    n.block.body.some(verificationGuard)&&isReturn(n.handler.body));
  const invalidIndex=statements.findIndex(n=>n.type==='IfStatement'&&isReturn(n.consequent)&&isDispatch(n.consequent));
  const emptyIndex=statements.findIndex(n=>n.type==='IfStatement'&&isReturn(n.consequent)&&
    contains(n.test,m=>m.type==='MemberExpression'&&m.object.name===messageBinding&&property(m)==='length')&&
    contains(n.test,m=>m.type==='Identifier'&&m.name===attachmentBinding));
  const proceedCalls=[];
  walk(pre.fn.body,(n,parents)=>{
    if(n.type==='CallExpression'&&n.callee.name===proceed)proceedCalls.push({node:n,parent:parents.at(-1)});
  });
  if(verificationIndex>=0){
    const guard=statements[verificationIndex].block.body.find(verificationGuard);
    const verifyCall=guard.test.argument.argument;
    const recipients=verifyCall.type==='CallExpression'&&verifyCall.arguments[0]?.type==='Identifier'?verifyCall.arguments[0].name:null;
    const derivesRecipients=recipients&&contains(pre.fn.body,n=>n.type==='VariableDeclarator'&&n.id.name===recipients&&
      n.init?.type==='CallExpression'&&n.init.arguments[0]?.type==='ArrayExpression'&&
      n.init.arguments[0].elements.length===1&&modelAttributes(n.init.arguments[0].elements[0])&&n.start<guard.start);
    const changesRecipients=recipients&&contains(pre.fn.body,n=>n.type==='AssignmentExpression'&&n.left.name===recipients);
    if(!derivesRecipients||changesRecipients)throw Error('Unsupported Signal verification-recipient contract');
  }
  if(invalidIndex>=0){
    const invalid=statements[invalidIndex];
    const derivesInvalid=contains(pre.fn.body,n=>n.type==='VariableDeclarator'&&n.id.type==='Identifier'&&
      n.init?.type==='CallExpression'&&modelAttributes(n.init.arguments[0])&&n.start<invalid.start&&
      contains(invalid.test,t=>t.type==='Identifier'&&t.name===n.id.name));
    if(!derivesInvalid)throw Error('Unsupported Signal invalid-conversation contract');
  }
  const call=only(proceedCalls,'single send callback');
  const callbackIndex=statements.findIndex(n=>{
    if(n.type!=='ExpressionStatement')return false;
    const tail=n.expression.type==='SequenceExpression'?n.expression.expressions.at(-1):n.expression;
    return tail.type==='AwaitExpression'&&tail.argument===call.node;
  });
  if (!messageBinding||!attachmentBinding||!isDispatch(outer.block)||call.parent.type!=='AwaitExpression'||
      !(verificationIndex>=0&&verificationIndex<invalidIndex&&invalidIndex<emptyIndex&&emptyIndex<callbackIndex)) {
    throw Error('Unsupported Signal verification ordering, cancellation or draft-attachment contract');
  }
  const queue = only(queues, 'draft-preserving queue');
  if (!queue.value.async || !patternKeys(queue.value.params[0]).includes('body') ||
      !patternKeys(queue.value.params[0]).includes('attachments') || !patternKeys(queue.value.params[1]).includes('dontClearDraft')) {
    throw Error('Unsupported Signal draft-preserving queue contract');
  }
  const draftField=objectPattern(queue.value.params[1]).properties.find(p=>key(p)==='dontClearDraft');
  const draftBinding=draftField.value.type==='AssignmentPattern'?draftField.value.left.name:draftField.value.name;
  const propagatesDraft=contains(queue.value.body,n=>n.type==='CallExpression'&&property(n.callee)==='beforeMessageSend'&&
    n.arguments[0]?.type==='ObjectExpression'&&n.arguments[0].properties.some(p=>key(p)==='dontClearDraft'&&p.value.name===draftBinding));
  const reassignsDraft=contains(queue.value.body,n=>n.type==='AssignmentExpression'&&n.left.name===draftBinding);
  const terminal=queue.value.body.body.at(-1);
  if(!draftBinding||!propagatesDraft||reassignsDraft||terminal?.type!=='ReturnStatement'||!terminal.argument||terminal.argument.name==='undefined') {
    throw Error('Unsupported Signal draft-preservation/result contract');
  }
  const before=only(beforeSends,'draft-clearing implementation');
  const keepField=objectPattern(before.value.params[0])?.properties?.find(p=>key(p)==='dontClearDraft');
  const keepBinding=keepField?.value?.name;
  let draftProperties;
  walk(before.value.body,n=>{
    if(n.type==='VariableDeclarator'&&n.id.type==='Identifier'&&n.init?.type==='ConditionalExpression'&&
      n.init.test.name===keepBinding&&n.init.consequent.type==='ObjectExpression'&&n.init.consequent.properties.length===0&&
      n.init.alternate.type==='ObjectExpression'&&n.init.alternate.properties.some(p=>key(p)==='draft')&&
      n.init.alternate.properties.some(p=>key(p)==='quotedMessageId'))draftProperties=n.id.name;
  });
  const appliesConditional=contains(before.value.body,n=>n.type==='CallExpression'&&n.callee.object?.type==='ThisExpression'&&
    property(n.callee)==='set'&&n.arguments[0]?.type==='ObjectExpression'&&
    n.arguments[0].properties.some(p=>p.type==='SpreadElement'&&p.argument.name===draftProperties));
  const protectedFields=new Set(['draft','draftEditMessage','draftBodyRanges','draftIsViewOnce','draftTimestamp','quotedMessageId','draftAttachments']);
  const overridesDraft=contains(before.value.body,n=>{
    if(n.type==='AssignmentExpression')return n.left.name===keepBinding||n.left.name===draftProperties||
      (n.left.type==='MemberExpression'&&(n.left.object.name===draftProperties||protectedFields.has(property(n.left))));
    if(n.type==='UnaryExpression'&&n.operator==='delete'&&n.argument.type==='MemberExpression')return protectedFields.has(property(n.argument));
    if(n.type!=='CallExpression'||n.callee.object?.type!=='ThisExpression'||!['set','unset'].includes(property(n.callee)))return false;
    if(protectedFields.has(literalText(n.arguments[0])))return true;
    return n.arguments[0]?.type==='ObjectExpression'&&n.arguments[0].properties.some(p=>p.type!=='SpreadElement'&&protectedFields.has(key(p)));
  });
  if(!keepBinding||!draftProperties||!appliesConditional||overridesDraft)throw Error('Unsupported Signal conditional draft retention or override');
  const note = only(notifications, 'processed notification');
  if (note.node.value.params.length !== 1 || note.node.value.params[0].type !== 'Identifier') throw Error('Unsupported notification arguments');
  const constructors = [];
  walk(note.node.value.body, n => {
    if (n.type === 'NewExpression' && n.callee.type === 'MemberExpression' &&
        n.callee.object.name === 'window' && property(n.callee) === 'Notification') constructors.push(n);
  });
  const ctor = only(constructors, 'notification constructor');
  if (ctor.arguments.length !== 2 || !contains(note.node.value.body, n => n.type === 'AssignmentExpression' && property(n.left) === 'onclick')) {
    throw Error('Unsupported notification click/constructor contract');
  }
  const scope = [...note.parents].reverse().find(n => n.type === 'FunctionExpression' && n.params.some(p => p.name === 'require'));
  if (!scope || !pre.parents.includes(scope) || !scope.body.body.includes(pre.fn)) throw Error('Unsupported hook lexical scope');
  return {tree, scope, pre:pre.fn, data:note.node.value.params[0].name, ctor};
}
// SQL readers are imported by destructuring inside a lazy initializer. Capture
// the outer reader Proxy, not an alias assigned only after that initializer runs.
function navigationReader(tree, scope) {
  const keys=['getConversationRangeCenteredOnMessage','getOlderMessagesByConversation',
    'getMessageMetricsForConversation','getMessageById','getMostRecentAddressableMessages',
    'getMostRecentAddressableNondisappearingMessages','getNewerMessagesByConversation',
    'getPinnedMessagesPreloadDataForConversation'];
  const candidates=[];
  walk(tree,(n,parents)=>{
    if(n.type==='AssignmentExpression'&&n.left.type==='ObjectPattern'&&n.right.type==='Identifier'&&
      keys.every(k=>patternKeys(n.left).includes(k))) candidates.push({name:n.right.name,parents});
  });
  if(candidates.length!==1)return null;
  const {name,parents}=candidates[0];
  const declares=(pattern)=>contains(pattern,n=>n.type==='Identifier'&&n.name===name);
  if(!scope.body.body.some(n=>n.type==='VariableDeclaration'&&n.declarations.some(d=>d.id.type==='Identifier'&&d.id.name===name)))return null;
  function outerBinding(ancestors) {
    const index=ancestors.indexOf(scope);if(index<0)return false;
    return !ancestors.slice(index+1).some(n=>
      ((n.type==='FunctionDeclaration'||n.type==='FunctionExpression'||n.type==='ArrowFunctionExpression')&&n.params.some(declares))||
      (n.type==='BlockStatement'&&n!==scope.body&&n.body.some(s=>s.type==='VariableDeclaration'&&s.declarations.some(d=>declares(d.id)))));
  }
  if(!outerBinding(parents))return null;
  let proxies=0;
  walk(tree,(n,ancestors)=>{
    if(n.type==='AssignmentExpression'&&n.left.name===name&&n.right.type==='NewExpression'&&
      n.right.callee.name==='Proxy'&&n.right.arguments[0]?.type==='ObjectExpression'&&
      n.right.arguments[1]?.type==='ObjectExpression'&&n.right.arguments[1].properties.some(p=>key(p)==='get')&&outerBinding(ancestors)) proxies++;
  });
  return proxies===1?name:null;
}

// Independently checked optional contracts: incompatibility never disables base notifications.
function polishFeatures(source,parsed=null) {
 const result={read:false,archive:false,mute:false,sendState:false};
 let tree=parsed;try{tree??=acorn.parse(source,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true});}catch{return result;}
 const methods=new Map(),functions=new Map(),archiveBindings=new Set();
 const calls=(node,name,predicate=()=>true)=>contains(node,n=>n.type==='CallExpression'&&property(n.callee)===name&&predicate(n));
 const thisCall=(node,name,predicate=()=>true)=>calls(node,name,n=>n.callee.object?.type==='ThisExpression'&&predicate(n));
 const field=(node,name)=>node?.type==='ObjectExpression'?node.properties.find(p=>key(p)===name)?.value:null;
 const isTrue=node=>literalText(node)===true||(node?.type==='UnaryExpression'&&node.operator==='!'&&literalText(node.argument)===0);
 const defaultReceipt=param=>param?.type==='AssignmentPattern'&&isTrue(field(param.right,'sendReadReceipts'));
 walk(tree,n=>{
  if(n.type==='MethodDefinition') {const name=key(n);if(!methods.has(name))methods.set(name,[]);methods.get(name).push(n);}
  if(n.type==='FunctionDeclaration'&&n.id)functions.set(n.id.name,n);
  if(n.type==='Property'&&key(n)==='onArchive'&&n.value.type==='Identifier')archiveBindings.add(n.value.name);
  if(n.type==='FunctionExpression'||n.type==='ArrowFunctionExpression') {
   const assignments=new Set();
   walk(n.body,m=>{if(m.type==='AssignmentExpression'&&m.left.type==='MemberExpression'&&literalText(m.right)===property(m.left))assignments.add(property(m.left));});
   if(['Failed','Pending','Sent','Delivered','Read','Viewed','Skipped'].every(k=>assignments.has(k)))result.sendState=true;
  }
 });
 const one=name=>methods.get(name)?.length===1?methods.get(name)[0].value:null;
 const marked=one('setMarkedUnread'),read=one('markRead');
 const markedParam=marked?.params[0]?.name;
 if(markedParam&&thisCall(marked.body,'set',n=>field(n.arguments[0],'markedUnread')?.name===markedParam)&&
    thisCall(marked.body,'captureChange',n=>literalText(n.arguments[0])==='markedUnread')&&read?.async&&read.params[0]?.type==='Identifier'&&defaultReceipt(read.params[1])) {
  const m=read.params[0].name,o=read.params[1].left?.name;
  const delegates=[];walk(read.body,n=>{
   if(n.type==='AwaitExpression'&&n.argument.type==='CallExpression') {
    const c=n.argument,a=c.arguments;
    if(c.callee.type==='Identifier'&&a.length===3&&a[0].type==='MemberExpression'&&a[0].object.type==='ThisExpression'&&property(a[0])==='attributes'&&a[1].name===m&&a[2].name===o)delegates.push(c.callee.name);
   }
  });
  if(delegates.length===1&&thisCall(read.body,'throttledUpdateUnread')) {
   const fn=functions.get(delegates[0]),message=fn?.params[1]?.name;
   result.read=!!(fn?.async&&message&&defaultReceipt(fn.params[2])&&calls(fn.body,'getUnreadByConversationAndMarkRead',n=>{
    const boundary=field(n.arguments[0],'readMessageReceivedAt');
    return boundary?.type==='MemberExpression'&&boundary.object.name===message&&property(boundary)==='received_at';
   }));
  }
 }
 for(const name of archiveBindings) {
  const fn=functions.get(name);
  if(fn&&contains(fn,n=>literalText(n)==='onArchive: Conversation not found!')&&calls(fn,'setArchived',n=>n.arguments.length===1&&isTrue(n.arguments[0])))result.archive=true;
 }
 const mute=one('setMuteExpiration'),value=mute?.params[0]?.type==='AssignmentPattern'?mute.params[0].left?.name:mute?.params[0]?.name;
 result.mute=!!(value&&thisCall(mute.body,'set',n=>field(n.arguments[0],'muteExpiresAt')?.name===value)&&thisCall(mute.body,'startMuteTimer')&&thisCall(mute.body,'captureChange',n=>literalText(n.arguments[0])==='mutedUntilTimestamp'));
 return result;
}

function ordinaryHooks(source,parsed=null) {
 let tree=parsed;try{tree??=acorn.parse(source,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true});}catch{return null;}
 const producers=[],forwards=[];
 const prop=(object,name)=>object.properties.find(p=>key(p)===name)?.value;
 walk(tree,(node,parents)=>{
  if(node.type!=='CallExpression'||node.arguments.length!==1||node.arguments[0].type!=='ObjectExpression')return;
  const object=node.arguments[0],method=property(node.callee);
  if(method==='add'&&['senderTitle','conversationId','iconUrl','isExpiringMessage','messageId','reaction','pollVote','sentAt','type'].every(k=>prop(object,k))) {
   const fn=[...parents].reverse().find(n=>n.type==='FunctionDeclaration');
   const event=fn?.async&&fn.params.length===1&&fn.params[0].type==='Identifier'?fn.params[0].name:null;
   const guard=kind=>contains(fn,n=>n.type==='BinaryExpression'&&n.operator==='==='&&n.left.type==='MemberExpression'&&n.left.object.name===event&&property(n.left)==='kind'&&literalText(n.right)===kind);
   if(event&&['normalMessage','deliveryIssue','pollTerminate'].every(guard)&&contains(fn,n=>n.type==='CallExpression'&&property(n.callee)==='getAvatarOrIdenticon'))producers.push({object,value:`${event}.kind`});
  }
  if(method==='rawNotify'&&['messageId','reaction','pollVote','title','body'].every(k=>prop(object,k))) {
   const message=prop(object,'messageId'),data=message?.type==='MemberExpression'&&property(message)==='messageId'&&message.object.type==='Identifier'?message.object.name:null;
   const fn=[...parents].reverse().find(n=>n.type==='MethodDefinition');
   if(data&&['reaction','pollVote'].every(k=>prop(object,k)?.type==='MemberExpression'&&prop(object,k).object.name===data&&property(prop(object,k))===k)&&fn&&contains(fn,n=>n.type==='Property'&&key(n)==='notificationData'&&n.value.name===data))forwards.push({object,value:`${data}._portholeKind`});
  }
 });
 if(producers.length!==1||forwards.length!==1)return null;
 const edits=[];
 for(const hook of [producers[0],forwards[0]]) {
  const existing=prop(hook.object,'_portholeKind');
  if(existing) {if(source.slice(existing.start,existing.end)!==hook.value)return null;}
  else edits.push({start:hook.object.end-1,end:hook.object.end-1,text:`,_portholeKind:${hook.value}`});
 }
 return edits;
}
function applyEdits(source,edits) {
 for(const edit of edits.sort((a,b)=>b.start-a.start))source=source.slice(0,edit.start)+edit.text+source.slice(edit.end);
 return source;
}

function patchSource(source) {
  if (source.includes(MARKER)) {
    let tree;try{tree=acorn.parse(source,{ecmaVersion:'latest',sourceType:'script',allowReturnOutsideFunction:true});}catch{throw Error('Unsupported existing adapter syntax');}
    const installs=[];
    walk(tree,(n,parents)=>{
      if(n.type==='AssignmentExpression'&&n.left.type==='MemberExpression'&&n.left.object.name==='globalThis'&&
        property(n.left)==='__portholeSignalReplies'&&n.right.type==='CallExpression'&&property(n.right.callee)==='install')installs.push({node:n,parents});
    });
    const installed=only(installs,'existing adapter bootstrap');
    const options=installed.node.right.arguments[0];
    const lookup=options?.type==='ObjectExpression'?options.properties.find(p=>key(p)==='lookupMessage')?.value:null;
    const scope=[...installed.parents].reverse().find(n=>n.type==='FunctionExpression'&&n.params.some(p=>p.name==='require'));
    const reader=scope?navigationReader(tree,scope):null;
    const valid=reader?lookup?.type==='ArrowFunctionExpression'&&lookup.params.length===1&&lookup.params[0].type==='Identifier'&&
      lookup.body.type==='CallExpression'&&lookup.body.callee.object?.name===reader&&property(lookup.body.callee)==='getMessageById'&&
      lookup.body.arguments.length===1&&lookup.body.arguments[0].name===lookup.params[0].name:
      lookup?.type==='Literal'&&lookup.value===null;
    if(!valid)throw Error('Unsupported or incomplete existing navigation hook');
    const hooks=ordinaryHooks(source,tree),features={...polishFeatures(source,tree),ordinary:hooks!==null};
    const feature=options.properties.find(p=>key(p)==='features');
    const edits=hooks??[];
    if(feature)edits.push({start:feature.value.start,end:feature.value.end,text:JSON.stringify(features)});
    else edits.push({start:options.end-1,end:options.end-1,text:`,features:${JSON.stringify(features)}`});
    return applyEdits(source,edits);
  }
  const info = analyze(source);
  const reader = navigationReader(info.tree, info.scope);
  const lookup = reader ? `id=>${reader}.getMessageById(id)` : 'null';
  const hooks=ordinaryHooks(source,info.tree),features={...polishFeatures(source,info.tree),ordinary:hooks!==null};
  const args = info.ctor.arguments.map(n => source.slice(n.start,n.end)).join(', ');
  const replacement = `globalThis.__portholeSignalReplies.notification(${info.data},window.Notification,[${args}])`;
  const initialization = `\n${MARKER}\ntry { globalThis.__portholeSignalReplies = require(${JSON.stringify(MODULE)}).install({window, getPreSendChecks:()=>${info.pre.id.name},lookupMessage:${lookup},features:${JSON.stringify(features)}}); } catch (_) { globalThis.__portholeSignalReplies = {notification:(_data,Constructor,args)=>Reflect.construct(Constructor,args)}; }\n`;
  const result=applyEdits(source,[...(hooks??[]),{start:info.ctor.start,end:info.ctor.end,text:replacement},
    {start:info.scope.body.start+1,end:info.scope.body.start+1,text:initialization}]);
  acorn.parse(result,{ecmaVersion:'latest', sourceType:'script', allowReturnOutsideFunction:true});
  return result;
}
function readArchive(buffer) {
  if (buffer.length < 16 || buffer.readUInt32LE(0) !== 4) throw Error('Unsupported ASAR header');
  const headerSize = buffer.readUInt32LE(4), jsonSize = buffer.readUInt32LE(12);
  if (headerSize < 8 || jsonSize > headerSize-8 || 8+headerSize > buffer.length) throw Error('Unsupported ASAR lengths');
  const header = JSON.parse(buffer.subarray(16,16+jsonSize));
  return {header,content:buffer.subarray(8+headerSize)};
}
function encodeArchive(header, content) {
  const json = Buffer.from(JSON.stringify(header));
  const pickleSize = (json.length+4+3)&~3;
  const buffer = Buffer.alloc(16+pickleSize-4);
  buffer.writeUInt32LE(4,0);buffer.writeUInt32LE(pickleSize+4,4);buffer.writeUInt32LE(pickleSize,8);buffer.writeUInt32LE(json.length,12);
  json.copy(buffer,16);
  return Buffer.concat([buffer,content]);
}
function patchArchive(file, transform = patchSource, entryPath = ['bundles', 'preload', 'main.js']) {
  let temp;
  try {
    const original = fs.readFileSync(file), {header,content} = readArchive(original);
    const preload = entryPath.reduce((entry, name) => entry?.files?.[name], header);
    if (!preload || preload.unpacked || preload.link) throw Error('Unsupported Signal preload layout');
    const offset = Number(preload.offset), size=preload.size;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset<0 || size<0 || offset+size>content.length) throw Error('Unsupported Signal preload range');
    const source=content.subarray(offset,offset+size).toString('utf8'), replacement=Buffer.from(transform(source));
    if (replacement.equals(content.subarray(offset,offset+size))) return true;
    const delta=replacement.length-size;
    function adjust(entry) {
      for (const child of Object.values(entry.files??{})) {
        if (child === preload || child.unpacked || child.link) continue;
        if (child.files) adjust(child);
        else if (Number(child.offset)>=offset+size) child.offset=String(Number(child.offset)+delta);
        else if (Number(child.offset)+child.size>offset) throw Error('Unsupported overlapping ASAR entries');
      }
    }
    adjust(header);preload.size=replacement.length;
    if (preload.integrity) {
      const blockSize=preload.integrity.blockSize;
      if (preload.integrity.algorithm !== 'SHA256' || !Number.isSafeInteger(blockSize) || blockSize<=0) throw Error('Unsupported ASAR integrity');
      const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
      preload.integrity.hash=digest(replacement);preload.integrity.blocks=[];
      for(let start=0;start<replacement.length;start+=blockSize) preload.integrity.blocks.push(digest(replacement.subarray(start,start+blockSize)));
    }
    const changed=Buffer.concat([content.subarray(0,offset),replacement,content.subarray(offset+size)]);
    const result=encodeArchive(header,changed);
    readArchive(result); // Validate before replacing any vendor bytes.
    temp=file+'.porthole-'+process.pid;
    fs.writeFileSync(temp,result,{mode:fs.statSync(file).mode,flag:'wx'});
    fs.renameSync(temp,file);return true;
  } catch (error) {
    if(temp) try { fs.unlinkSync(temp); } catch {}
    return false;
  }
}
module.exports={walk,property,literalText,ordinaryHooks,polishFeatures,analyze,patchSource,readArchive,encodeArchive,patchArchive};
if(require.main===module) {
  const file=process.argv[2]??'/opt/Signal/resources/app.asar';
  const enabled=patchArchive(file);
  console.log(enabled?'Signal quick reply: feature contract passed':'Signal quick reply unavailable: original notifications retained');
}

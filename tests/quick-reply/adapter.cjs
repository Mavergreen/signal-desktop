'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createAdapter,BrokerTransport}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
class Transport extends EventEmitter { constructor(){super();this.sent=[];} send(value){this.sent.push(value);return true;} }
function environment() {
  const transport=new Transport(),calls=[],originals=[],draft={body:'unfinished',attachments:['photo'],quote:'old quote'};
  const conversation={getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend:async(...args)=>{calls.push(args);return {id:'queued-message'};}};
  const window={ConversationController:{get:()=>conversation},reduxStore:{dispatch:()=>{}},IPC:{showWindow:()=>{calls.push('show');}}};
  const checks=async(id,options,dispatch,proceed)=>{calls.push(['checks',id,options]);await proceed();};
  const adapter=createAdapter({window,getPreSendChecks:()=>checks,transport});
  class Original { constructor(title,options){this.title=title;this.options=options;this.original=true;originals.push(this);} close(){this.closed=true;} }
  const show=()=>adapter.notification({type:'Message',conversationId:'conversation',messageId:'message'},Original,['sender',{body:'filtered preview',silent:true}]);
  return {transport,calls,originals,draft,conversation,window,adapter,show,Original};
}
(async()=>{
 const backpressure=new BrokerTransport();backpressure.child={stdin:{writable:true,writableLength:0,write:()=>false}};
 assert.equal(backpressure.send({op:'close',token:'test'}),true,'backpressure still means bytes queued');
 let e=environment();assert(e.show().original,'original before broker ready');
 e.transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});
 const note=e.show();assert(!note.original);assert.equal(e.transport.sent[0].body,'filtered preview');
 const token=e.transport.sent[0].token;assert.match(token,/^[a-f0-9]{32}$/);
 let clicked=0;note.onclick=()=>clicked++;
 e.transport.emit('message',{op:'action',token});assert.equal(clicked,1);
 // A separate live note owns this reply; clicking the previous one does not affect it.
 e.show();const replyToken=e.transport.sent.findLast(v=>v.op==='show').token;
 e.transport.emit('message',{op:'reply',token:replyToken,request:'r1',text:'Reply 👋'});await tick();
 const queueCall=e.calls.find(v=>Array.isArray(v)&&v[0]?.body);
 assert.deepEqual(queueCall,[{body:'Reply 👋',attachments:[]},{dontClearDraft:true}]);
 assert.deepEqual(e.calls[0],['checks','conversation',{message:'Reply 👋',draftAttachments:[]}]);
 assert.deepEqual(e.draft,{body:'unfinished',attachments:['photo'],quote:'old quote'});
 assert(e.transport.sent.some(v=>v.op==='result'&&v.request==='r1'&&v.status==='accepted'));
 e.transport.emit('message',{op:'reply',token:replyToken,request:'r2',text:'duplicate'});await tick();
 assert.equal(e.calls.filter(v=>Array.isArray(v)&&v[0]?.body).length,1);
 for(const text of ['', '   ', 'bad\0text', 'x'.repeat(65537)]) {
  e.show();const token=e.transport.sent.findLast(v=>v.op==='show').token;
  e.transport.emit('message',{op:'reply',token,request:text||'empty',text});await tick();
 }
 assert.equal(e.calls.filter(v=>Array.isArray(v)&&v[0]?.body).length,1);
 e=environment();e.transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});
 e.conversation.isBlocked=()=>true;assert(e.show().original,'blocked conversations retain original notification');
 e.conversation.isBlocked=()=>false;e.conversation.getAccepted=()=>false;assert(e.show().original,'message requests retain original');
 e.conversation.getAccepted=()=>true;e.show();let token2=e.transport.sent.findLast(v=>v.op==='show').token;
 e.conversation.isBlocked=()=>true;e.transport.emit('message',{op:'reply',token:token2,request:'blocked',text:'no'});await tick();assert.equal(e.calls.length,0);
 e=environment();const transport=new Transport();let callbacks=0;
 const canceled=createAdapter({window:e.window,transport,getPreSendChecks:()=>async()=>{}});
 transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});
 canceled.notification({type:'Message',conversationId:'conversation',messageId:'message'},e.Original,['title',{body:'preview'}]);
 transport.emit('message',{op:'reply',token:transport.sent[0].token,request:'cancel',text:'no send'});await tick();
 assert.equal(e.calls.length,0);assert(transport.sent.some(v=>v.op==='result'&&v.status==='rejected'));
 for(const outcome of ['throw','undefined']) {
  e=environment();e.conversation.enqueueMessageForSend=async()=>{if(outcome==='throw')throw Error('uncertain after persistence');};
  e.transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});e.show();
  e.transport.emit('message',{op:'reply',token:e.transport.sent[0].token,request:outcome,text:'text'});await tick();
  assert(e.transport.sent.some(v=>v.op==='result'&&v.status==='unknown'));
 }
 e=environment();e.transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});e.show();
 const current=e.show();let fallbackClick=0;current.onclick=()=>fallbackClick++;
 e.transport.emit('close');assert.equal(e.originals.length,2,'broker loss restores both active ordinary notifications');
 e.originals[1].onclick();assert.equal(fallbackClick,1);current.close();assert(e.originals[1].closed);
 assert(e.show().original,'future notifications fall back');
 for(const cancel of ['close','disconnect','stop']) {
  e=environment();const transport=new Transport();let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const adapter=createAdapter({window:e.window,transport,getPreSendChecks:()=>async(id,opts,dispatch,proceed)=>{await gate;await proceed();}});
  transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});
  const note=adapter.notification({type:'Message',conversationId:'conversation',messageId:'message'},e.Original,['sender',{body:'preview'}]);
  transport.emit('message',{op:'reply',token:transport.sent[0].token,request:'waiting',text:'must not send'});
  await tick();assert.equal(e.calls.length,0);
  if(cancel==='close')note.close();else if(cancel==='disconnect')transport.emit('close');else adapter.stop();
  release();await tick();assert.equal(e.calls.length,0,'canceled pending check cannot enqueue: '+cancel);
 }
 e=environment();e.transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies']});
 for(const extra of [{storyId:'story'},{pollVote:{}},{reaction:{}}, {messageId:null}]) {
  assert(e.adapter.notification({type:'Message',conversationId:'conversation',messageId:'message',...extra},e.Original,['sender',{body:'preview'}]).original,'special messages keep original behavior');
 }
 console.log('PASS: original fallback, filtered previews, exact conversation, checks, draft isolation, one-shot, rejection and unknown');
})().catch(error=>{console.error(error);process.exitCode=1;});

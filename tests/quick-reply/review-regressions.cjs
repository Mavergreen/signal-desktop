'use strict';
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createAdapter}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const {createSendWatch}=require('../../signal-desktop.assets/porthole-signal-send-watch.cjs');
const P='11111111-1111-4111-8111-111111111111',C='22222222-2222-4222-8222-222222222222',M='33333333-3333-4333-8333-333333333333';
const tick=()=>new Promise(r=>setImmediate(r));
function env({attributes={id:M,conversationId:C,type:'incoming',received_at:10},kind='normalMessage',read}={}) {
 let profile=P,disk=[],timer,storeReads=0;const calls=[],sent=[],transport=new EventEmitter();transport.send=m=>(sent.push(m),true);
 const model={getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend(){},queueJob:async(n,fn)=>fn(),markRead:read??(async()=>calls.push('read')),setMarkedUnread:()=>calls.push('clear-unread')};
 const window={ConversationController:{get:()=>model,getOurConversationId:()=>profile},reduxStore:{dispatch(){}},reduxActions:{conversations:{showConversation(){}}},Events:{showConversationViaNotification(){}},IPC:{showWindow(){}}};
 const store={read:()=>{storeReads++;return disk;},write:r=>{disk=structuredClone(r);}};
 const adapter=createAdapter({window,transport,features:{read:true,ordinary:true,sendState:true},getPreSendChecks:()=>()=>{},lookupMessage:async()=>attributes,watchStore:()=>window.SignalContext?store:null,watchOptions:{schedule:fn=>(timer=fn,1),cancel(){}}});
 class Original{}
 return {adapter,window,model,calls,sent,transport,storeReads:()=>storeReads,setDisk:r=>disk=r,disk:()=>disk,timer:()=>timer,profile:p=>profile=p,
 ready:()=>transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-navigation','porthole.notification-actions']}),
 show:()=>adapter.notification({type:'Message',_portholeKind:kind,conversationId:C,messageId:M},Original,['Title',{body:'filtered'}])};
}
(async()=>{
 const failures=[];async function test(name,fn){try{await fn();}catch(e){failures.push(name+': '+e.message);}}
 await test('lazy startup restores pending journal without new notification',async()=>{
  const e=env({attributes:{id:M,conversationId:C,type:'outgoing',sendStateByConversationId:{[C]:{status:'Failed'}}}});
  assert.equal(e.storeReads(),0,'vendor has not assigned SignalContext yet');
  e.setDisk([{id:M,target:{v:1,profile:P,conversation:C,message:M},at:Date.now(),shown:false}]);
  e.window.SignalContext={};e.ready();assert.equal(e.storeReads(),1);assert.equal(typeof e.timer(),'function');
  e.timer()();await tick();const failure=e.sent.find(m=>m.op==='show'&&m.reply===false);assert(failure,'existing pending journal must produce late failure alert');
  e.transport.emit('message',{op:'shown',token:failure.token,id:1});await tick();e.adapter.stop();
 });
 for(const kind of ['deliveryIssue','pollTerminate'])await test('special producer '+kind,async()=>{const e=env({kind});e.ready();e.show();assert(!e.sent.find(m=>m.op==='show')?.actions?.length);e.adapter.stop();});
 for(const attributes of [{id:M,conversationId:C,type:'delivery-issue',received_at:10},{id:M,conversationId:C,type:'incoming',received_at:10,pollTerminate:{}}])await test('special stored message '+attributes.type,async()=>{
  const e=env({attributes});e.ready();e.show();const token=e.sent.find(m=>m.op==='show').token;e.transport.emit('message',{op:'action',token,action:'mark-read'});await tick();assert.equal(e.calls.length,0);e.adapter.stop();
 });
 await test('profile switch while markRead awaits',async()=>{
  let finish;const e=env({read:()=>new Promise(r=>finish=r)});e.ready();e.show();e.transport.emit('message',{op:'action',token:e.sent.find(m=>m.op==='show').token,action:'mark-read'});await tick();e.profile(C);finish();await tick();assert(!e.calls.includes('clear-unread'));e.adapter.stop();
 });
 await test('normal markRead notification withdrawal still succeeds',async()=>{
  let e;e=env({read:async()=>{e.transport.emit('message',{op:'closed',token:e.sent.find(m=>m.op==='show').token});}});
  e.ready();e.show();const token=e.sent.find(m=>m.op==='show').token;e.transport.emit('message',{op:'action',token,action:'mark-read'});await tick();
  assert(e.calls.includes('clear-unread'));assert(e.sent.some(m=>m.op==='action-result'&&m.status==='accepted'));e.adapter.stop();
 });
 await test('mixed failed and pending recipients is partial',async()=>{
  const alerts=[],target={v:1,profile:P,conversation:C,message:M},attributes={id:M,conversationId:C,type:'outgoing',sendStateByConversationId:{[C]:{status:'Failed'},[M]:{status:'Pending'}}};
  const watcher=createSendWatch({lookupMessage:async()=>attributes,currentProfile:()=>P,notify:async a=>(alerts.push(a),true),store:{read:()=>[],write(){}},schedule:()=>1,cancel(){}});watcher.track(attributes,target);await watcher.check();assert.match(alerts[0].body,/some recipients/);watcher.stop();
 });
 if(failures.length)throw Error(failures.join('\n'));
 console.log('PASS: lazy journal bootstrap, ordinary-message eligibility, post-read profile and partial pending states');
})().catch(e=>{console.error(e);process.exitCode=1;});

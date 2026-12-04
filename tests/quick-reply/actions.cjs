'use strict';
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createAdapter}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const P='11111111-1111-4111-8111-111111111111',C='22222222-2222-4222-8222-222222222222',M='33333333-3333-4333-8333-333333333333';
const tick=()=>new Promise(r=>setImmediate(r));
function env({lookup,features={read:true,archive:true,mute:true}}={}) {
 const calls=[],transport=new EventEmitter();transport.sent=[];transport.send=m=>(transport.sent.push(m),true);
 const state={profile:P};const model={getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend:async()=>({id:M}),markRead:async(...a)=>calls.push(['read',...a]),queueJob:async(name,fn)=>fn(),setMarkedUnread:v=>calls.push(['unread',v]),setMuteExpiration:v=>calls.push(['mute',v])};
 const window={ConversationController:{get:id=>id===C?model:null,getOurConversationId:()=>state.profile},reduxStore:{dispatch:a=>{if(!a)throw Error('bound action already dispatched');calls.push(['dispatch',a]);}},reduxActions:{conversations:{showConversation(){},onArchive:id=>{calls.push(['archive',id]);}}},IPC:{showWindow(){}},Events:{showConversationViaNotification(){}}};
 const adapter=createAdapter({window,transport,features,lookupMessage:lookup??(async id=>({id,conversationId:C,type:'incoming',received_at:123})),getPreSendChecks:()=>async()=>{}});
 transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-navigation','porthole.notification-actions']});
 class Original{}
 const note=adapter.notification({type:'Message',conversationId:C,messageId:M},Original,['Filtered title',{body:'Filtered body'}]);
 const shown=transport.sent.find(m=>m.op==='show');
 const act=id=>transport.emit('message',{op:'action',token:shown.token,action:id});
 return {adapter,transport,model,window,state,calls,note,shown,act};
}
(async()=>{
 let e=env();assert.deepEqual(e.shown.actions,['mark-read','Mark as Read','archive','Archive','mute-1h','Mute for 1 Hour','mute-8h','Mute for 8 Hours','mute-1d','Mute for 1 Day']);
 e.act('mark-read');e.act('mark-read');await tick();assert.equal(e.calls.filter(c=>c[0]==='read').length,1);
 assert.deepEqual(e.calls.find(c=>c[0]==='read'),['read',{id:M,conversationId:C,type:'incoming',received_at:123},{sendReadReceipts:true}]);
 assert(e.transport.sent.some(m=>m.op==='action-result'&&m.status==='accepted'));
 e=env();e.act('archive');await tick();assert.deepEqual(e.calls,[['archive',C]]);assert(e.transport.sent.some(m=>m.op==='action-result'&&m.status==='accepted'));
 e=env();const now=Date.now();e.act('mute-8h');await tick();assert(e.calls[0][1]>=now+8*3600000&&e.calls[0][1]<=Date.now()+8*3600000);
 for(const change of ['profile','blocked','deleted','wrong-message','no-boundary','closed','forged','missing-feature']) {
  let release; e=env({lookup:()=>new Promise(r=>release=r),features:change==='missing-feature'?{}:undefined});
  if(change==='closed')e.note.close();
  e.act(change==='forged'?'delete-everything':'mark-read');await tick();
  if(change==='profile')e.state.profile=C;if(change==='blocked')e.model.isBlocked=()=>true;
  if(change==='deleted')e.window.ConversationController.get=()=>null;
  release?.({id:change==='wrong-message'?C:M,conversationId:C,...(change==='no-boundary'?{}:{received_at:123})});await tick();
  assert.equal(e.calls.length,0,change);
 }
 e=env();e.transport.emit('message',{op:'closed',token:e.shown.token});await tick();assert.equal(e.calls.length,0,'dismiss is not read');
 console.log('PASS: exact-target read/archive/mute, feature gates, profile revalidation and one-shot actions');
})().catch(e=>{console.error(e);process.exitCode=1;});

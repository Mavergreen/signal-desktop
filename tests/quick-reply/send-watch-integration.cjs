'use strict';
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {createAdapter}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const P='11111111-1111-4111-8111-111111111111',C='22222222-2222-4222-8222-222222222222',M='33333333-3333-4333-8333-333333333333',Q='44444444-4444-4444-8444-444444444444';
const tick=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const transport=new EventEmitter(),sent=[];transport.send=m=>(sent.push(m),true);let disk=[],timer,profile=P,release;
 const queued={id:Q,conversationId:C,type:'outgoing',sendStateByConversationId:{[C]:{status:'Failed'}}};
 const window={ConversationController:{get:()=>({getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend:async()=>queued}),getOurConversationId:()=>profile},reduxStore:{dispatch(){}},reduxActions:{conversations:{showConversation(){}}},Events:{showConversationViaNotification(){}},IPC:{showWindow(){}}};
 const adapter=createAdapter({window,transport,features:{sendState:true},getPreSendChecks:()=>async(id,opts,dispatch,proceed)=>proceed(),lookupMessage:async()=>queued,watchStore:{read:()=>disk,write:r=>{disk=structuredClone(r);}},watchOptions:{schedule:fn=>(timer=fn,1),cancel(){}}});
 transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-navigation']});
 class Original{}
 adapter.notification({type:'Message',conversationId:C,messageId:M},Original,['Sender',{body:'filtered body'}]);
 transport.emit('message',{op:'reply',token:sent[0].token,request:'a'.repeat(32),text:'must never be persisted'});await tick();
 assert.equal(disk.length,1);assert.equal(disk[0].id,Q);assert(!JSON.stringify(disk).includes('must never'));
 timer();await tick();const failure=sent.find(m=>m.op==='show'&&m.reply===false);assert(failure);assert.equal(JSON.parse(failure.navigationTarget).message,Q);
 transport.emit('message',{op:'shown',token:failure.token,id:99});await tick();assert.equal(disk[0].shown,true);adapter.stop();
 // A notification from one profile cannot authorize a quick reply after switching.
 let sends=0;window.ConversationController.get=()=>({getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend:async()=>{sends++;return queued;}});
 const second=createAdapter({window,transport,getPreSendChecks:()=>async(id,opts,dispatch,proceed)=>{await new Promise(r=>release=r);await proceed();},lookupMessage:async()=>queued});
 transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-navigation']});
 const start=sent.length;second.notification({type:'Message',conversationId:C,messageId:M},Original,['Sender',{body:'body'}]);
 transport.emit('message',{op:'reply',token:sent[start].token,request:'b'.repeat(32),text:'no send'});await tick();profile=C;release();await tick();assert.equal(sends,0,'revalidate originating profile after pre-send checks');second.stop();
 console.log('PASS: accepted reply journal, late failure acknowledgement and profile-bound quick reply');
})().catch(e=>{console.error(e);process.exitCode=1;});

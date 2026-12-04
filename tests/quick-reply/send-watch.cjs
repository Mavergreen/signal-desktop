'use strict';
const assert=require('node:assert/strict');
const {createSendWatch}=require('../../signal-desktop.assets/porthole-signal-send-watch.cjs');
const P='11111111-1111-4111-8111-111111111111',C='22222222-2222-4222-8222-222222222222',M='33333333-3333-4333-8333-333333333333',R='44444444-4444-4444-8444-444444444444';
const target={v:1,profile:P,conversation:C,message:M};
function env(saved=[]) {
 let disk=structuredClone(saved),now=1000000000,profile=P;const alerts=[];
 const state={id:M,conversationId:C,type:'outgoing',sendStateByConversationId:{[R]:{status:'Pending'},[P]:{status:'Sent'}}};
 const opts={lookupMessage:async()=>state,currentProfile:()=>profile,notify:async r=>(alerts.push(r),true),store:{read:()=>disk,write:r=>{disk=structuredClone(r);}},clock:()=>now,schedule:()=>1,cancel(){}};
 return {opts,state,alerts,target,watch:()=>createSendWatch(opts),disk:()=>disk,time:t=>{now=t;},profile:p=>{profile=p;}};
}
(async()=>{
 let e=env(),w=e.watch();w.track(e.state,target);await w.check();assert.equal(e.alerts.length,0,'pending is not failure');
 assert(!JSON.stringify(e.disk()).includes('body'),'journal has no message text');
 e.state.sendStateByConversationId[R].status='Failed';await w.check();await w.check();assert.equal(e.alerts.length,1);assert.match(e.alerts[0].body,/could not be sent/);
 w.stop();w=e.watch();await w.check();assert.equal(e.alerts.length,1,'restart after acknowledgement deduplicates');w.stop();
 e=env();w=e.watch();w.track(e.state,target);e.state.sendStateByConversationId[R].status='Sent';await w.check();assert.equal(e.disk().length,0);w.stop();
 e=env();w=e.watch();w.track(e.state,target);e.state.sendStateByConversationId[R].status='Failed';e.state.sendStateByConversationId[C]={status:'Delivered'};await w.check();assert.match(e.alerts[0].body,/some recipients/i);w.stop();
 e=env();e.opts.notify=async()=>false;w=e.watch();w.track(e.state,target);e.state.sendStateByConversationId[R].status='Failed';await w.check();w.stop();
 assert.equal(e.disk()[0].shown,false,'unacknowledged alert remains pending');e.opts.notify=async r=>(e.alerts.push(r),true);w=e.watch();await w.check();assert.equal(e.alerts.length,1,'restart before acknowledgement retries alert, never message');w.stop();
 for(const state of ['profile','unknown','wrong-message','wrong-conversation']) {
  e=env();w=e.watch();w.track(e.state,target);e.state.sendStateByConversationId[R].status='Failed';
  if(state==='profile')e.profile(C);if(state==='unknown')e.state.sendStateByConversationId[R].status='Future';if(state==='wrong-message')e.state.id=C;if(state==='wrong-conversation')e.state.conversationId=P;
  await w.check();assert.equal(e.alerts.length,0,state);w.stop();
 }
 e=env();e.opts.lookupMessage=async()=>null;w=e.watch();w.track(e.state,target);await w.check();assert.equal(e.alerts.length,0,'deleted message is not failure');w.stop();
 e=env();let finish;e.opts.lookupMessage=()=>new Promise(r=>finish=r);w=e.watch();w.track(e.state,target);const checking=w.check();await Promise.resolve();e.profile(C);finish({...e.state,sendStateByConversationId:{[R]:{status:'Failed'}}});await checking;assert.equal(e.alerts.length,0);w.stop();
 e=env();w=e.watch();for(let i=0;i<140;i++){const id=i.toString(16).padStart(8,'0')+'-3333-4333-8333-333333333333';w.track({...e.state,id},{...target,message:id});}assert.equal(e.disk().length,128);e.time(1000000000+7*86400000+1);await w.check();assert.equal(e.disk().length,0);w.stop();
 console.log('PASS: queued versus failed, partial failure, exact targets, bounded journal, restart and acknowledgement boundaries');
})().catch(e=>{console.error(e);process.exitCode=1;});

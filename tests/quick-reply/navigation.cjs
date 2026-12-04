'use strict';
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createAdapter}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const PROFILE='11111111-1111-4111-8111-111111111111';
const CONVERSATION='22222222-2222-4222-8222-222222222222';
const MESSAGE='33333333-3333-4333-8333-333333333333';
const OTHER='44444444-4444-4444-8444-444444444444';
const SECOND_MESSAGE='55555555-5555-4555-8555-555555555555';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
class Transport extends EventEmitter { constructor(){super();this.sent=[];} send(m){this.sent.push(m);return true;} }
function environment(lookup) {
 const transport=new Transport(),opened=[],lookups=[],state={profile:PROFILE,shows:0};
 const model={getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend:()=>{throw Error('navigation cannot send');}};
 const models=new Map([[CONVERSATION,model],[OTHER,model]]);
 const window={ConversationController:{get:id=>models.get(id),getOurConversationId:()=>state.profile},
   reduxStore:{dispatch(){}},reduxActions:{conversations:{showConversation(){}}},IPC:{showWindow(){state.shows++;}},
   Events:{showConversationViaNotification:data=>opened.push(data)}};
 const adapter=createAdapter({window,transport,getPreSendChecks:()=>async()=>{},
   lookupMessage:async id=>{lookups.push(id);return lookup?lookup(id):{id,conversationId:CONVERSATION};}});
 transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-navigation']});
 class Original {constructor(){this.original=true;} close(){}}
 const target=(changes={})=>JSON.stringify({v:1,profile:PROFILE,conversation:CONVERSATION,message:MESSAGE,...changes});
 const navigate=(request='a'.repeat(32),value=target())=>transport.emit('message',{op:'navigate',request,target:value,deadline:Date.now()+30000});
 const status=request=>transport.sent.findLast(m=>m.op==='navigation-result'&&m.request===request)?.status;
 return {transport,opened,lookups,state,models,window,adapter,target,navigate,status,Original};
}
(async()=>{
 let e=environment();
 e.adapter.notification({type:'Message',conversationId:CONVERSATION,messageId:MESSAGE},e.Original,['Private title',{body:'Filtered preview'}]);
 const offered=e.transport.sent.find(m=>m.op==='show');
 assert.equal(typeof offered.navigationTarget,'string');
 assert.deepEqual(JSON.parse(offered.navigationTarget),{v:1,profile:PROFILE,conversation:CONVERSATION,message:MESSAGE});
 assert(!offered.navigationTarget.includes('Private')&&!offered.navigationTarget.includes('Filtered'));
 e.navigate();await tick();assert.deepEqual(e.opened,[{conversationId:CONVERSATION,messageId:MESSAGE}]);
 assert.equal(e.status('a'.repeat(32)),'opened');assert.equal(e.state.shows,1);
 e.navigate();await tick();assert.equal(e.opened.length,1,'duplicate request cannot reopen');assert.equal(e.lookups.length,1);
 e.navigate('a'.repeat(32),e.target({conversation:OTHER}));await tick();assert.equal(e.opened.length,1,'changed target on same request cannot navigate');
 e=environment(()=>undefined);e.navigate();await tick();assert.deepEqual(e.opened,[{conversationId:CONVERSATION}]);
 e=environment(()=>({id:OTHER,conversationId:CONVERSATION}));e.navigate();await tick();assert.deepEqual(e.opened,[{conversationId:CONVERSATION}]);
 e=environment(()=>({id:MESSAGE,conversationId:OTHER}));e.navigate();await tick();assert.deepEqual(e.opened,[{conversationId:CONVERSATION}]);
 e=environment(()=>{throw Error('lookup unavailable');});e.navigate();await tick();assert.deepEqual(e.opened,[{conversationId:CONVERSATION}]);
 e=environment();e.state.profile=OTHER;e.navigate();await tick();assert.equal(e.opened.length,0);assert.equal(e.lookups.length,0);assert.equal(e.status('a'.repeat(32)),'profile-mismatch');
 e=environment();e.models.delete(CONVERSATION);e.navigate();await tick();assert.equal(e.opened.length,0);assert.equal(e.status('a'.repeat(32)),'not-found');
 e=environment();const events=e.window.Events;e.window.Events=null;e.navigate();await tick();assert.equal(e.status('a'.repeat(32)),'not-ready');
 e.window.Events=events;e.navigate();await tick();assert.equal(e.opened.length,1,'startup not-ready must not poison request cache');
 e=environment();const actions=e.window.reduxActions;e.window.reduxActions=null;e.navigate();await tick();
 assert.equal(e.status('a'.repeat(32)),'not-ready');assert.equal(e.opened.length,0);
 e.window.reduxActions=actions;e.navigate();await tick();assert.equal(e.opened.length,1,'bound Redux actions must become ready before navigation');
 for(const cancel of ['profile','conversation','stop','disconnect']) {
  let finish;e=environment(()=>new Promise(resolve=>{finish=resolve;}));e.navigate();await tick();
  if(cancel==='profile')e.state.profile=OTHER;
  if(cancel==='conversation')e.models.delete(CONVERSATION);
  if(cancel==='stop')e.adapter.stop();
  if(cancel==='disconnect')e.transport.emit('close');
  finish({id:MESSAGE,conversationId:CONVERSATION});await tick();assert.equal(e.opened.length,0,'revalidate after lookup: '+cancel);
 }
 const pending=new Map();e=environment(id=>new Promise(resolve=>pending.set(id,resolve)));
 e.navigate();await tick();e.navigate('b'.repeat(32),e.target({conversation:OTHER,message:SECOND_MESSAGE}));await tick();
 pending.get(SECOND_MESSAGE)({id:SECOND_MESSAGE,conversationId:OTHER});await tick();
 pending.get(MESSAGE)({id:MESSAGE,conversationId:CONVERSATION});await tick();
 assert.deepEqual(e.opened,[{conversationId:OTHER,messageId:SECOND_MESSAGE}]);assert.equal(e.status('a'.repeat(32)),'canceled');
 e=environment();e.transport.emit('message',{op:'navigate',request:'c'.repeat(32),target:e.target(),deadline:Date.now()-1});await tick();
 assert.equal(e.opened.length,0);assert.equal(e.lookups.length,0);assert.equal(e.status('c'.repeat(32)),'unavailable');
 let now=Date.now(),finishLate;const clock=Date.now;
 try {
  Date.now=()=>now;e=environment(()=>new Promise(resolve=>{finishLate=resolve;}));e.navigate();await tick();
  now+=30001;finishLate({id:MESSAGE,conversationId:CONVERSATION});await tick();
  assert.equal(e.opened.length,0,'expired SQL lookup cannot navigate after native fallback');
  assert.equal(e.status('a'.repeat(32)),'unavailable');
 }finally{Date.now=clock;}
 e=environment();
 for(const bad of ['junk',JSON.stringify({v:2,profile:PROFILE,conversation:CONVERSATION,message:MESSAGE}),e.target({conversation:'bad'}),e.target({extra:'field'})]) {
  e.navigate(require('node:crypto').randomBytes(16).toString('hex'),bad);await tick();
 }
 assert.equal(e.opened.length,0);assert.equal(e.lookups.length,0);
 e=environment();e.models.get(CONVERSATION).isBlocked=()=>true;
 const note=e.adapter.notification({type:'Message',conversationId:CONVERSATION,messageId:MESSAGE},e.Original,['Title',{body:'Preview'}]);
 assert(!note.original,'navigation remains available when quick reply is ineligible');
 assert.equal(e.transport.sent.find(m=>m.op==='show').reply,false);
 console.log('PASS: stable metadata, profile binding, message fallback, startup retry, duplicate and latest-click navigation, no sends');
})().catch(error=>{console.error(error);process.exitCode=1;});

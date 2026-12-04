'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {ordinaryHooks,patchSource}=require('../../signal-desktop.assets/patch-signal-replies.cjs');
const source=`async function producer(event){if(event.kind==='normalMessage'){}else if(event.kind==='deliveryIssue'){}else if(event.kind==='pollTerminate'){};await model.getAvatarOrIdenticon();notes.add({senderTitle:title,conversationId:id,iconUrl:icon,isExpiringMessage:false,messageId:message.id,reaction:reaction,pollVote:vote,sentAt:message.timestamp,type:'Message'});}
class Notes {flush(){const processed=format({notificationData:data});this.rawNotify({conversationId:id,type:'Message',title:processed.title,body:processed.body,messageId:data.messageId,reaction:data.reaction,pollVote:data.pollVote});}}`;
assert(ordinaryHooks(source));assert(!ordinaryHooks(source.replace('pollVote:data.pollVote','pollVote:other.pollVote')));
assert(!ordinaryHooks(source.replace("event.kind==='normalMessage'","event.other==='normalMessage'")));
assert(!ordinaryHooks(source+source),'ambiguous producer refuses actions');
if(process.argv[2]) {
 const vendor=fs.readFileSync(process.argv[2],'utf8');assert(ordinaryHooks(vendor));
 const patched=patchSource(vendor);assert(patched.includes('"ordinary":true'));assert.equal((patched.match(/_portholeKind:/g)||[]).length,2);
 assert.equal(patchSource(patched),patched,'kind hooks idempotent');
}
console.log('PASS: verified ordinary-message producer kind survives notification privacy formatting');

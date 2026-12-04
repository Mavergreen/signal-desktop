'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const {polishFeatures}=require('../../signal-desktop.assets/patch-signal-replies.cjs');
const source=`
async function reader(attrs,message,options={sendReadReceipts:true}) { return db.getUnreadByConversationAndMarkRead({conversationId:attrs.id,readMessageReceivedAt:message.received_at}); }
class Model {
 async markRead(message,options={sendReadReceipts:true}) {await reader(this.attributes,message,options);this.throttledUpdateUnread();}
 setMarkedUnread(value){this.set({markedUnread:value});this.captureChange('markedUnread');}
 setMuteExpiration(value=0){this.set({muteExpiresAt:value});this.startMuteTimer({viaStorageServiceSync:true});this.captureChange('mutedUntilTimestamp');}
}
function archive(id){const model=window.ConversationController.get(id);if(!model)throw Error('onArchive: Conversation not found!');model.setArchived(true);}
const actions={onArchive:archive};
const states=(function(e){return e.Failed='Failed',e.Pending='Pending',e.Sent='Sent',e.Delivered='Delivered',e.Read='Read',e.Viewed='Viewed',e.Skipped='Skipped',e})({});`;
assert.deepEqual(polishFeatures(source),{read:true,archive:true,mute:true,sendState:true});
assert.deepEqual(polishFeatures(source.replaceAll('true','!0')),{read:true,archive:true,mute:true,sendState:true});
for(const [field,before,after] of [['read','message.received_at','Date.now()'],['read','reader(this.attributes,message,options)','reader(this.attributes,other,options)'],['archive','model.setArchived(true)','model.setArchived(false)'],['mute',"this.captureChange('mutedUntilTimestamp')",'void 0'],['sendState',"e.Failed='Failed'","e.Failed='Oops'"]]) {
 assert.equal(polishFeatures(source.replace(before,after))[field],false,field+' must fail closed');
}
assert.deepEqual(polishFeatures('unsupported syntax >>>'),{read:false,archive:false,mute:false,sendState:false});
if(process.argv[2])assert.deepEqual(polishFeatures(fs.readFileSync(process.argv[2],'utf8')),{read:true,archive:true,mute:true,sendState:true});
console.log('PASS: structural mutation/send-state contracts, independent fallback and actual bundle');

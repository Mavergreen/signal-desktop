'use strict';
// Signal policy only. The broker/viewer treat these as ordinary app actions.
const DURATIONS={'mute-1h':3600000,'mute-8h':28800000,'mute-1d':86400000};
function offeredActions(features,model,window) {
 const actions=[];
 if(features.read&&typeof model.markRead==='function'&&typeof model.setMarkedUnread==='function'&&typeof model.queueJob==='function')actions.push('mark-read','Mark as Read');
 if(features.archive&&typeof window.reduxActions?.conversations?.onArchive==='function')actions.push('archive','Archive');
 if(features.mute&&typeof model.setMuteExpiration==='function')actions.push('mute-1h','Mute for 1 Hour','mute-8h','Mute for 8 Hours','mute-1d','Mute for 1 Day');
 return actions;
}
async function performAction({id,target,lookupMessage,valid,validAfterRead=valid,window}) {
 if(!valid())return 'rejected';
 const attributes=await lookupMessage(target.message);
 const model=valid();
 if(!model||attributes?.id!==target.message||attributes.conversationId!==target.conversation||attributes.type!=='incoming'||attributes.storyId!=null||attributes.pollTerminate!=null||attributes.pollVote!=null||attributes.reaction!=null||attributes.deletedForEveryone||attributes.isErased)return 'rejected';
 if(id==='mark-read') {
  if(!Number.isSafeInteger(attributes.received_at)||attributes.received_at<=0)return 'rejected';
  let done=false;
  await model.queueJob('portholeMarkRead',async()=>{
   if(valid()!==model)return;
   await model.markRead(attributes,{sendReadReceipts:true});
   if(validAfterRead()!==model)return;
   model.setMarkedUnread(false);done=true;
  });
  return done?'accepted':'rejected';
 }
 if(id==='archive') {await window.reduxActions.conversations.onArchive(target.conversation);return 'accepted';}
 if(Object.hasOwn(DURATIONS,id)){await model.setMuteExpiration(Date.now()+DURATIONS[id]);return 'accepted';}
 return 'rejected';
}
module.exports={offeredActions,performAction};

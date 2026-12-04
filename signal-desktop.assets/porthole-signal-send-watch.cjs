'use strict';
// Inspect only outgoing IDs created by this adapter. Never send or retry messages.
const fs=require('node:fs'),path=require('node:path');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGE=7*86400000,MAX=128,INTERVAL=30000;
const uuid=v=>typeof v==='string'&&UUID.test(v);
function validTarget(t){return t?.v===1&&uuid(t.profile)&&uuid(t.conversation)&&uuid(t.message);}
function fileStore(directory) {
 const filename=path.join(directory,'porthole-notification-sends.json');
 return {
  read(){try{if(fs.statSync(filename).size>131072)return [];return JSON.parse(fs.readFileSync(filename,'utf8'));}catch{return [];}},
  write(records){
   const temporary=filename+'.'+process.pid+'.tmp';let fd;
   try{fd=fs.openSync(temporary,'wx',0o600);fs.writeFileSync(fd,JSON.stringify(records));fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;fs.renameSync(temporary,filename);}
   finally{if(fd!==undefined)fs.closeSync(fd);try{fs.unlinkSync(temporary);}catch{}}
  }
 };
}
function createSendWatch({lookupMessage,currentProfile,notify,store,clock=Date.now,schedule=(fn,ms)=>{const t=setTimeout(fn,ms);t.unref?.();return t;},cancel=clearTimeout}) {
 let records=[],stopped=false,busy=false,timer=null,generation=0;
 try{const saved=store.read();if(Array.isArray(saved))records=saved.filter(r=>validTarget(r?.target)&&r.id===r.target.message&&Number.isSafeInteger(r.at)&&typeof r.shown==='boolean').map(r=>({id:r.id,target:{v:1,profile:r.target.profile,conversation:r.target.conversation,message:r.id},at:r.at,shown:r.shown})).slice(-MAX);}catch{}
 function persist(){try{store.write(records);}catch{ /* sending must still work when storage is unavailable */ }}
 function prune(){const now=clock();records=records.filter(r=>r.at<=now&&now-r.at<=AGE).slice(-MAX);}
 function arm(){if(!stopped&&!timer&&records.some(r=>!r.shown))timer=schedule(()=>{timer=null;void check();},INTERVAL);}
 function classify(attributes,profile) {
  const map=attributes?.sendStateByConversationId;
  if(!map||typeof map!=='object'||Array.isArray(map))return null;
  let entries=Object.entries(map);if(!entries.length||entries.length>4096)return null;
  // Self sync does not turn an otherwise failed send into partial delivery.
  const recipients=entries.filter(([id])=>id!==profile);if(recipients.length)entries=recipients;
  const statuses=entries.map(([,value])=>value?.status);
  if(statuses.some(s=>!['Failed','Pending','Sent','Delivered','Read','Viewed','Skipped'].includes(s)))return null;
  const failed=statuses.includes('Failed');
  if(failed)return statuses.some(s=>['Pending','Sent','Delivered','Read','Viewed'].includes(s))?'partial':'failed';
  return statuses.includes('Pending')?'pending':'sent';
 }
 async function check() {
  if(stopped||busy)return;
  busy=true;const version=generation,profile=currentProfile();
  prune();persist();
  try{
   // Sequential reads avoid flooding Signal's SQL worker with a backlog.
   for(const record of [...records]) {
    if(stopped||generation!==version||currentProfile()!==profile)break;
    if(record.shown||record.target.profile!==profile)continue;
    let attributes,timeout;
    try{attributes=await Promise.race([lookupMessage(record.id),new Promise(resolve=>{timeout=setTimeout(()=>resolve(null),5000);timeout.unref?.();})]);}catch{continue;}finally{clearTimeout(timeout);}
    if(stopped||generation!==version||currentProfile()!==profile)break;
    if(attributes?.id!==record.id||attributes.conversationId!==record.target.conversation||attributes.type!=='outgoing')continue;
    const status=classify(attributes,profile);
    if(status==='sent'){records=records.filter(r=>r!==record);persist();}
    else if(status==='failed'||status==='partial') {
     const body=status==='partial'?'A quick reply could not be sent to some recipients. Open Signal to review it before retrying.':'A quick reply could not be sent. Open Signal to review it.';
     let shown=false;try{shown=await notify({id:record.id,target:record.target,body});}catch{}
     if(shown&&!stopped&&generation===version){record.shown=true;persist();}
    }
   }
  }finally{busy=false;arm();}
 }
 prune();arm();
 return {
  track(attributes,target){
   if(stopped||!validTarget(target)||attributes?.id!==target.message||attributes.conversationId!==target.conversation||attributes.type!=='outgoing'||currentProfile()!==target.profile)return false;
   prune();if(records.some(r=>r.id===attributes.id&&r.target.profile===target.profile))return true;
   records.push({id:attributes.id,target:{v:1,profile:target.profile,conversation:target.conversation,message:target.message},at:clock(),shown:false});prune();persist();arm();return true;
  },check,
  stop(){stopped=true;generation++;if(timer!==null)cancel(timer);timer=null;}
 };
}
module.exports={createSendWatch,fileStore};

'use strict';
const assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {notificationImage}=require('../../signal-desktop.assets/porthole-signal-notification-image.cjs');
const {createAdapter}=require('../../signal-desktop.assets/porthole-signal-replies.cjs');
const PNG='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=';
function renderer({hang=false,big=false,output=PNG,mime='image/png'}={}) {
 const fetched=[],revoked=[];
 class Image {set src(v){if(v&&!hang){this.naturalWidth=big?100000:32;this.naturalHeight=32;queueMicrotask(()=>this.onload?.());}}}
 return {fetched,revoked,Image,AbortController,Blob,URL:{createObjectURL:()=> 'blob:synthetic',revokeObjectURL:u=>revoked.push(u)},fetch:async url=>{fetched.push(url);return {ok:true,headers:{get:k=>k==='Content-Type'?mime:null},body:{getReader(){let sent=false;return {async read(){if(sent)return {done:true};sent=true;return {done:false,value:Buffer.from(PNG,'base64')};},cancel(){}};}}};},document:{createElement:()=>({width:0,height:0,getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/png;base64,'+output})}};
}
(async()=>{
 let w=renderer();for(const input of [null,'https://example.invalid/avatar','file:///private/avatar','data:image/svg+xml;base64,PHN2Zz4='])assert.equal(await notificationImage(w,input),null);assert.equal(w.fetched.length,0);
 assert.equal(await notificationImage(w,'attachment://v2/approved-avatar?size=100'),PNG);assert.equal(w.revoked.length,1);
 assert.equal(await notificationImage(renderer({mime:'application/octet-stream'}),'attachment://v2/avatar?size=100'),PNG,'attachment response without MIME is sniffed from bounded bytes');
 let local=renderer();local.fetch=async()=>{throw Error('Signal connect-src excludes data URLs');};assert.equal(await notificationImage(local,'data:image/png;base64,'+PNG),PNG,'approved data images do not need a fetch');
 assert.equal(await notificationImage(renderer({big:true}),'blob:approved'),null);
 assert.equal(await notificationImage(renderer({output:'A'.repeat(400000)}),'blob:approved'),null);
 assert.equal(await notificationImage(renderer({hang:true}),'blob:approved',{timeout:10}),null);
 // The adapter must wait only for approved media and never post a closed alert.
 const transport=new EventEmitter(),sent=[];transport.send=m=>(sent.push(m),true);w=renderer();
 Object.assign(w,{ConversationController:{get:()=>({getAccepted:()=>true,isBlocked:()=>false,enqueueMessageForSend(){}})},reduxStore:{dispatch(){}}});
 const adapter=createAdapter({window:w,transport,getPreSendChecks:()=>()=>{}});transport.emit('message',{op:'ready',capabilities:['porthole.notification-replies','porthole.notification-images']});
 class Original{}
 adapter.notification({type:'Message',conversationId:'c',messageId:'m'},Original,['Filtered title',{body:'filtered body',icon:'blob:approved'}]);
 await new Promise(r=>setTimeout(r,5));assert.equal(sent.find(m=>m.op==='show').image,PNG);
 const before=sent.filter(m=>m.op==='show').length;
 const note=adapter.notification({type:'Message',conversationId:'c',messageId:'m2'},Original,['Filtered title',{body:'body',icon:'blob:approved'}]);note.close();await new Promise(r=>setTimeout(r,5));assert.equal(sent.filter(m=>m.op==='show').length,before);
 const fetches=w.fetched.length;adapter.notification({type:'Message',conversationId:'c',messageId:'m3'},Original,['Signal',{body:'new message'}]);assert.equal(w.fetched.length,fetches,'privacy removed avatar: no extra lookup');adapter.stop();
 console.log('PASS: privacy-filtered icon only, local sources, bounds, timeout, cleanup and closed-alert suppression');
})().catch(e=>{console.error(e);process.exitCode=1;});

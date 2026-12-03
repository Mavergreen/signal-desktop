'use strict';
// Signal-only policy. Notification transport and native UI live in Porthole.
const {EventEmitter}=require('node:events');
const {randomBytes}=require('node:crypto');
const {spawn}=require('node:child_process');
const {notificationImage}=require('./porthole-signal-notification-image.cjs');
const {createSendWatch,fileStore}=require('./porthole-signal-send-watch.cjs');
const {offeredActions,performAction}=require('./porthole-signal-actions.cjs');
const CAPABILITY='porthole.notification-replies';
const NAVIGATION='porthole.notification-navigation';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST=/^[0-9a-f]{32}$/;
const uuid=value=>typeof value==='string'&&UUID.test(value);
const validText=text=>typeof text==='string'&&text.trim().length>0&&!text.includes('\0')&&Buffer.byteLength(text,'utf8')<=65536;
class BrokerTransport extends EventEmitter {
  constructor() {
    super();this.pending='';this.child=null;this.closed=false;
  }
  start() {
    try {
      this.child=spawn('python3',['/usr/local/bin/porthole-notification-broker'],{stdio:['pipe','pipe','ignore']});
      this.child.stdout.setEncoding('utf8');
      this.child.stdout.on('data',chunk=>{
        this.pending+=chunk;
        if(Buffer.byteLength(this.pending)>1024*1024){this.close();return;}
        let end;
        while((end=this.pending.indexOf('\n'))>=0){
          const line=this.pending.slice(0,end);this.pending=this.pending.slice(end+1);
          try{this.emit('message',JSON.parse(line));}catch{}
        }
      });
      this.child.stdin.on('error',()=>this.close());
      this.child.on('error',()=>this.close());this.child.on('exit',()=>this.close());
    } catch {this.close();}
  }
  send(value) {
    if(this.closed||!this.child?.stdin?.writable||this.child.stdin.writableLength>1024*1024)return false;
    try {this.child.stdin.write(JSON.stringify(value)+'\n');return true;}catch {this.close();return false;}
  }
  close() {
    if(this.closed)return;this.closed=true;
    this.child?.stdin?.end();this.emit('close');
  }
}
function createAdapter({window,getPreSendChecks,transport,lookupMessage=null,features={},watchStore=null,watchOptions={}}) {
  let ready=false,navigationReady=false,actionsReady=false,imagesReady=false,alive=true,navigationGeneration=0;
  const notes=new Map(),navigationRequests=new Map(),failureAlerts=new Map();
  function failureAlert(record) {
    if(!ready||!alive||currentProfile()!==record.target.profile)return Promise.resolve(false);
    const token=randomBytes(16).toString('hex');
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{failureAlerts.delete(token);resolve(false);},10000);timer.unref?.();
      failureAlerts.set(token,{finish:shown=>{clearTimeout(timer);failureAlerts.delete(token);resolve(shown);}});
      if(!transport.send({op:'show',token,title:'Signal',body:record.body,reply:false,navigationTarget:JSON.stringify(record.target)}))failureAlerts.get(token)?.finish(false);
    });
  }
  let sendWatch=null,watchStartup=null;
  function ensureSendWatch() {
    if(sendWatch||!alive||!ready||!features.sendState||typeof lookupMessage!=='function'||!watchStore)return;
    let store;try{store=typeof watchStore==='function'?watchStore():watchStore;}catch{}
    if(store){sendWatch=createSendWatch({lookupMessage,currentProfile,notify:failureAlert,store,...watchOptions});return;}
    if(!watchStartup){watchStartup=setTimeout(()=>{watchStartup=null;ensureSendWatch();},1000);watchStartup.unref?.();}
  }
  function stopWatch(){if(watchStartup)clearTimeout(watchStartup);watchStartup=null;sendWatch?.stop();}

  function currentProfile() {
    if(!alive||!navigationReady||typeof lookupMessage!=='function'||
      typeof window.reduxStore?.dispatch!=='function'||typeof window.reduxActions?.conversations?.showConversation!=='function'||typeof window.Events?.showConversationViaNotification!=='function'||
      typeof window.IPC?.showWindow!=='function'||typeof window.ConversationController?.get!=='function'||
      typeof window.ConversationController?.getOurConversationId!=='function')return null;
    try {const profile=window.ConversationController.getOurConversationId();return uuid(profile)?profile:null;}catch{return null;}
  }
  function navigationTargetFor(data) {
    if(!['Message','Reaction','UnreadReminder'].includes(data?.type)||data.storyId!=null||!uuid(data.conversationId)||
      (data.messageId!=null&&!uuid(data.messageId)))return null;
    const profile=currentProfile();if(!profile)return null;
    try {if(!window.ConversationController.get(data.conversationId))return null;}catch{return null;}
    return JSON.stringify({v:1,profile,conversation:data.conversationId,message:data.messageId??null});
  }
  function decodeTarget(value) {
    if(typeof value!=='string'||value.includes('\0')||Buffer.byteLength(value,'utf8')>4096)return null;
    try {
      const target=JSON.parse(value);
      if(!target||typeof target!=='object'||Array.isArray(target)||
        Object.keys(target).sort().join(',')!=='conversation,message,profile,v'||target.v!==1||
        !uuid(target.profile)||!uuid(target.conversation)||(target.message!==null&&!uuid(target.message)))return null;
      return target;
    }catch{return null;}
  }
  function navigate(message) {
    const {request,target:value,deadline}=message;
    const emit=status=>transport.send({op:'navigation-result',request,status});
    if(typeof request!=='string'||!REQUEST.test(request)||!Number.isSafeInteger(deadline)){emit('unsupported');return;}
    const expires=Math.min(deadline,Date.now()+30000);
    const previous=navigationRequests.get(request);
    if(previous){
      if(previous.target!==value){emit('unsupported');return;}
      previous.deadline=Math.min(previous.deadline,expires);previous.promise.then(emit);return;
    }
    const generation=++navigationGeneration;
    if(expires<=Date.now()){emit('unavailable');return;}
    if(!currentProfile()){emit('not-ready');return;}
    const target=decodeTarget(value);
    if(!target){emit('unsupported');return;}
    const record={target:value,deadline:expires,done:false,promise:null};
    record.promise=Promise.resolve().then(async()=>{
      const valid=()=>alive&&navigationReady&&generation===navigationGeneration;
      const expired=()=>Date.now()>=record.deadline;
      if(!valid())return 'canceled';
      if(expired())return 'unavailable';
      if(currentProfile()!==target.profile)return 'profile-mismatch';
      try {
        if(!window.ConversationController.get(target.conversation))return 'not-found';
        let messageId;
        if(target.message){
          let attributes;
          try {attributes=await lookupMessage(target.message);}catch{}
          if(attributes?.id===target.message&&attributes.conversationId===target.conversation)messageId=target.message;
        }
        if(!valid())return 'canceled';
        if(expired())return 'unavailable';
        if(currentProfile()!==target.profile)return 'profile-mismatch';
        if(!window.ConversationController.get(target.conversation))return 'not-found';
        window.IPC.showWindow();
        if(!valid()||currentProfile()!==target.profile)return 'canceled';
        if(expired())return 'unavailable';
        window.Events.showConversationViaNotification({conversationId:target.conversation,...(messageId?{messageId}:{})});
        return 'opened';
      }catch{return 'unknown';}
    });
    navigationRequests.set(request,record);
    record.promise.then(status=>{
      record.done=true;emit(status);
      // Bounded idempotency history; pending lookups are never evicted.
      if(navigationRequests.size>512){for(const [id,entry] of navigationRequests){if(entry.done&&id!==request){navigationRequests.delete(id);break;}}}
    });
  }
  function conversationFor(data) {
    if((Object.hasOwn(features,'ordinary')&&(!features.ordinary||data?._portholeKind!=='normalMessage'))||data?.type!=='Message'||typeof data.conversationId!=='string'||!data.conversationId||
        typeof data.messageId!=='string'||!data.messageId||data.storyId!=null||data.reaction!=null||data.pollVote!=null)return null;
    try {
      const model=window.ConversationController?.get(data.conversationId);
      if(!model||typeof model.getAccepted!=='function'||typeof model.isBlocked!=='function'||
          typeof model.enqueueMessageForSend!=='function'||typeof window.reduxStore?.dispatch!=='function'||
          typeof getPreSendChecks()!=='function')return null;
      return model.getAccepted({ignoreEmptyConvo:true})&&!model.isBlocked()?model:null;
    }catch{return null;}
  }
  function restore(note) {
    if(note.closed||note.consumed||note.fallback)return;
    try {note.fallback=note.makeOriginal();note.fallback.onclick=note.onclick;}catch{}
    notes.delete(note.token);
  }
  function close(note) {
    if(note.closed)return;note.closed=true;notes.delete(note.token);
    note.fallback?.close?.();
    transport.send({op:'close',token:note.token});
  }
  async function reply(message) {
    const note=notes.get(message.token);
    const result=status=>transport.send({op:'result',request:message.request,status});
    if(!note||!note.canReply||note.closed||note.consumed||typeof message.request!=='string'||!validText(message.text)){result('rejected');return;}
    note.consumed=true;let status='rejected',enqueueStarted=false,callbackRan=false,focusTimer;
    try {
      if(!conversationFor(note.data)||(note.target&&currentProfile()!==note.target.profile)){result(status);close(note);return;}
      // Normal checks can display an identity-verification prompt. Bring Signal up
      // only when those checks remain pending, not for an ordinary background reply.
      focusTimer=setTimeout(()=>{if(ready&&!note.closed&&notes.get(note.token)===note)try{window.IPC?.showWindow?.();}catch{}},1000);
      await getPreSendChecks()(note.data.conversationId,{message:message.text,draftAttachments:[]},
        window.reduxStore.dispatch,async()=>{
          if(callbackRan)return;callbackRan=true;clearTimeout(focusTimer);
          if(!ready||note.closed||notes.get(note.token)!==note||(note.target&&currentProfile()!==note.target.profile))return;
          const model=conversationFor(note.data);if(!model)return;
          enqueueStarted=true;
          const queued=await model.enqueueMessageForSend({body:message.text,attachments:[]},{dontClearDraft:true});
          status=queued&&typeof queued.id==='string'&&queued.id?'accepted':'unknown';
          if(status==='accepted'&&sendWatch) {
            const target=note.target&&currentProfile()===note.target.profile?navigationTargetFor({type:'Message',conversationId:note.data.conversationId,messageId:queued.id}):null;
            if(target)sendWatch.track(queued,decodeTarget(target));
          }
        });
    }catch{status=enqueueStarted?'unknown':'rejected';}
    finally{clearTimeout(focusTimer);}
    result(status);close(note);
  }
  async function action(message) {
    const note=notes.get(message.token);
    const result=status=>transport.send({op:'action-result',token:message.token,status});
    if(!note||note.closed||note.consumed||!note.actions?.filter((v,i)=>i%2===0).includes(message.action)){result('rejected');return;}
    note.consumed=true;
    const currentModel=()=>{
      if(!alive||!actionsReady||currentProfile()!==note.target?.profile)return null;
      const model=conversationFor(note.data);
      return model&&offeredActions(features,model,window).filter((v,i)=>i%2===0).includes(message.action)?model:null;
    };
    const valid=()=>!note.closed&&notes.get(note.token)===note?currentModel():null;
    let status='rejected';
    try{status=await performAction({id:message.action,target:note.target,lookupMessage,valid,validAfterRead:currentModel,window});}catch{status='unknown';}
    result(status);close(note);
  }
  transport.on('message',message=>{
    if(!message||typeof message!=='object')return;
    if(message.op==='ready'){imagesReady=alive&&Array.isArray(message.capabilities)&&message.capabilities.includes('porthole.notification-images');actionsReady=alive&&Array.isArray(message.capabilities)&&message.capabilities.includes('porthole.notification-actions');ready=alive&&Array.isArray(message.capabilities)&&message.capabilities.includes(CAPABILITY);navigationReady=alive&&Array.isArray(message.capabilities)&&message.capabilities.includes(NAVIGATION);ensureSendWatch();return;}
    if(message.op==='navigate'){navigate(message);return;}
    if(failureAlerts.has(message.token)&&['shown','error'].includes(message.op)){failureAlerts.get(message.token).finish(message.op==='shown');return;}
    if(message.op==='action'&&typeof message.action==='string'){void action(message);return;}
    const note=notes.get(message.token);
    if(message.op==='reply'){void reply(message);return;}
    if(!note)return;
    if(message.op==='action'&&!note.closed&&!note.consumed){const click=note.onclick;close(note);if(typeof click==='function')click.call(note);}
    else if(message.op==='closed'){note.closed=true;notes.delete(note.token);}
    else if(message.op==='error'){restore(note);transport.send({op:'close',token:note.token});}
  });
  transport.on('close',()=>{stopWatch();for(const alert of [...failureAlerts.values()])alert.finish(false);ready=false;navigationReady=false;alive=false;navigationGeneration++;for(const note of [...notes.values()])restore(note);notes.clear();});
  return {
    notification(data,Constructor,args) {
      const fallback=()=>Reflect.construct(Constructor,args);
      const navigationTarget=navigationTargetFor(data);
      const model=conversationFor(data);
      const canReply=ready&&!!model;
      const actions=actionsReady&&navigationTarget&&model?offeredActions(features,model,window):[];
      if((!canReply&&!navigationTarget)||notes.size>=32||typeof args?.[0]!=='string'||typeof args?.[1]?.body!=='string')return fallback();
      const token=randomBytes(16).toString('hex');
      const note={token,data:{type:data.type,_portholeKind:data._portholeKind,conversationId:data.conversationId,messageId:data.messageId},closed:false,consumed:false,canReply,actions,target:navigationTarget?decodeTarget(navigationTarget):null,onclick:null,makeOriginal:fallback,fallback:null,
        close(){close(this);}};
      notes.set(token,note);
      const payload={op:'show',token,title:args[0],body:args[1].body,reply:canReply,...(actions.length?{actions}:{}),...(navigationTarget?{navigationTarget}:{})};
      if(imagesReady&&args[1].icon) {
        void notificationImage(window,args[1].icon).then(image=>{
          if(!alive||note.closed||note.consumed||notes.get(token)!==note)return;
          if(!transport.send({...payload,...(image?{image}:{})}))restore(note);
        });
      } else if(!transport.send(payload)) {
        notes.delete(token);note.closed=true;return fallback();
      }
      return note;
    },
    stop(){stopWatch();for(const alert of [...failureAlerts.values()])alert.finish(false);ready=false;navigationReady=false;alive=false;navigationGeneration++;for(const note of [...notes.values()])close(note);transport.close?.();}
  };
}
function install({window,getPreSendChecks,lookupMessage=null,features={}}) {
  const transport=new BrokerTransport();
  const watchStore=()=>{const directory=window.SignalContext?.getPath?.('userData');return typeof directory==='string'&&directory.startsWith('/')?fileStore(directory):null;};
  const adapter=createAdapter({window,getPreSendChecks,transport,lookupMessage,features,watchStore});
  transport.start();
  window.addEventListener?.('unload',()=>adapter.stop(),{once:true});
  return adapter;
}
module.exports={createAdapter,install,BrokerTransport};

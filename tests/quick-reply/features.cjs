'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const patcher = require('../../signal-desktop.assets/patch-signal-replies.cjs');
function fixture(name = 'checks') {
  return `(function(require, __dirname, exports) {
    async function ${name}(id, options, dispatch, proceed) {
      const model = window.ConversationController.get(id);
      if (!model) throw Error('withPreSendChecks: No conversation found');
      const {message} = options;
      const recipients = window.getRecipients([model.attributes]);
      const draftAttachments = options.draftAttachments ?? model.attributes.draftAttachments;
      try {
        dispatch(window.busy(true));
        try { if (!await window.verify(recipients)) return; } catch (error) { return; }
        const invalid = window.invalid(model.attributes);
        if (invalid != null) { dispatch(invalid); return; }
        if (!message?.length && !window.hasAttachments(draftAttachments)) return;
        await proceed();
      } finally { dispatch(window.busy(false)); }
    }
    var reader, range, older, metrics, readMessage, addressable, nondisappearing, newer, pinned;
    function initReader() {
      reader = new Proxy({}, {get(target, key) { return target[key]; }});
      ({getConversationRangeCenteredOnMessage:range,getOlderMessagesByConversation:older,
        getMessageMetricsForConversation:metrics,getMessageById:readMessage,
        getMostRecentAddressableMessages:addressable,getMostRecentAddressableNondisappearingMessages:nondisappearing,
        getNewerMessagesByConversation:newer,getPinnedMessagesPreloadDataForConversation:pinned} = reader);
    }
    class Queue {
      beforeMessageSend({dontClearDraft}) {
        const draftProperties = dontClearDraft ? {} : {draft:'',quotedMessageId:undefined};
        this.set({...draftProperties});
      }
      async enqueueMessageForSend({body, attachments}, {dontClearDraft = false} = {}) {
        this.beforeMessageSend({dontClearDraft}); return {id:'message'};
      }
    }
    class Notes {
      rawNotify(data) {
        log.info('NotificationService: showing a notification');
        const note = new window.Notification(data.title, {body: filter(data.body), silent: true});
        note.onclick = () => window.openConversation(data.conversationId);
        return note;
      }
    }
  })(require, __dirname, exports);`;
}
const original = fixture();
const result = patcher.patchSource(original);
assert(result.includes('getPreSendChecks:()=>checks'));
assert(result.includes('lookupMessage:id=>reader.getMessageById(id)'));
assert(patcher.patchSource(original.replace(/\breader\b/g,'renamedReader')).includes('lookupMessage:id=>renamedReader.getMessageById(id)'));
assert(patcher.patchSource(original.replace('getMessageById:readMessage','getDifferentMessage:readMessage')).includes('lookupMessage:null'));
assert(patcher.patchSource(original.replace('function initReader() {','function initReader() { let reader;')).includes('lookupMessage:null'));
assert(result.includes('.notification(data,window.Notification,[data.title, {body: filter(data.body), silent: true}])'));
assert(result.includes('note.onclick = () => window.openConversation'));
assert(patcher.patchSource(fixture('renamedBinding')).includes('getPreSendChecks:()=>renamedBinding'));
for (const bad of [original.replace('dontClearDraft', 'clearEverything'), original.replace('ConversationController.get(id)', 'ConversationController.get(window.currentConversationId)'), original.replace('this.set({...draftProperties});','this.set({...draftProperties,draft:""});'), original.replace('await proceed();', '').replace('dispatch(window.busy(true));', 'await proceed(); dispatch(window.busy(true));'), original.replace('dontClearDraft ? {}', 'false ? {}'), original.replace('this.beforeMessageSend({dontClearDraft})','this.beforeMessageSend({dontClearDraft:false})'), original.replace('if (!await window.verify(recipients)) return;', 'await window.verify(recipients);'), original.replace('options.draftAttachments ?? model.attributes.draftAttachments','model.attributes.draftAttachments'), original.replace('await proceed()', 'await other()'), original.replace('new window.Notification', 'new window.Other'), original + original, original.replace('rawNotify(data)', 'rawNotify(data, extra)')]) {
  assert.throws(() => patcher.patchSource(bad), /unsupported|ambiguous/i);
}
assert.equal(patcher.patchSource(result), result, 'already patched is idempotent');
assert.equal(patcher.patchSource(result.replace(/,features:\{[^}]+\}/,'')),result,'recognized previous bootstrap gains current feature gates');
assert.throws(()=>patcher.patchSource(result.replace(',lookupMessage:id=>reader.getMessageById(id)','')),/unsupported/i,'older same-marker bootstrap cannot claim navigation support');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signal-features-'));
try {
  const archive = path.join(dir, 'app.asar');
  const content = Buffer.from(original);
  fs.writeFileSync(archive, patcher.encodeArchive({files:{bundles:{files:{preload:{files:{'main.js':{offset:'0',size:content.length}}}}}}}, content));
  assert.equal(patcher.patchArchive(archive), true);
  const parsed = patcher.readArchive(fs.readFileSync(archive));
  assert(parsed.content.toString().includes('getPreSendChecks:()=>checks'));
  assert.equal(patcher.patchArchive(archive), true);
  const invalid = Buffer.from('unsupported app');
  fs.writeFileSync(archive, invalid);
  assert.equal(patcher.patchArchive(archive), false);
  assert.deepEqual(fs.readFileSync(archive), invalid);
} finally { fs.rmSync(dir, {recursive:true,force:true}); }
if (process.argv[2]) {
  const actual = fs.readFileSync(process.argv[2], 'utf8');
  const patched=patcher.patchSource(actual);
  assert(patched.includes('getPreSendChecks:()=>'));
  assert.match(patched,/lookupMessage:id=>[A-Za-z_$][\w$]*\.getMessageById\(id\)/);
  console.log('Actual downloaded Signal preload: feature contract passes');
}
console.log('PASS: feature-based structural hooks, rename compatibility, refusal, ASAR and idempotence');

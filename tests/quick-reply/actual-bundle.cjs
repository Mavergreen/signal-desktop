'use strict';
// Optional integration: reads a disposable copy of a downloaded vendor archive.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {patchArchive,readArchive}=require('../../signal-desktop.assets/patch-signal-replies.cjs');
const crypto=require('node:crypto');
const original=readArchive(fs.readFileSync(process.argv[2]));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'signal-asar-contract-'));
function entries(tree,prefix='',out=new Map()) {
 for(const [name,node] of Object.entries(tree.files??{})) {
  const filename=prefix?prefix+'/'+name:name;
  if(node.files) entries(node,filename,out);else out.set(filename,node);
 }
 return out;
}
try {
 const file=path.join(dir,'app.asar');fs.copyFileSync(process.argv[2],file);
 assert.equal(patchArchive(file),true);
 const changed=readArchive(fs.readFileSync(file));
 const before=entries(original.header),after=entries(changed.header);
 assert.deepEqual([...after.keys()],[...before.keys()]);
 for(const [name,item] of before) {
  if(item.unpacked||item.link)continue;
  const entry=after.get(name),bytes=changed.content.subarray(Number(entry.offset),Number(entry.offset)+entry.size);
  if(name==='bundles/preload/main.js') {
   assert(bytes.includes(Buffer.from('getPreSendChecks:()=>')));
   assert(bytes.includes(Buffer.from('features:{"read":true,"archive":true,"mute":true,"sendState":true,"ordinary":true}')));
   assert.equal((bytes.toString().match(/_portholeKind:/g)||[]).length,2);
   if(entry.integrity) assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),entry.integrity.hash);
  }else assert.deepEqual(bytes,original.content.subarray(Number(item.offset),Number(item.offset)+item.size),name+' unchanged');
 }
 console.log('PASS: actual vendor ASAR feature patch, all other bundled files preserved, preload integrity updated');
}finally{fs.rmSync(dir,{recursive:true,force:true});}

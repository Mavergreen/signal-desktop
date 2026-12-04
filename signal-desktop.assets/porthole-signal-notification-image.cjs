'use strict';
// Rasterize only the icon Signal already approved for its Notification constructor.
function notificationImage(window,source,{timeout=500}={}) {
 if(typeof source!=='string'||source.length>3*1024*1024||
    !(/^(attachment:\/\/|blob:)/.test(source)||/^data:image\/(png|jpeg|webp|gif);base64,/i.test(source))||
    typeof window.fetch!=='function'||typeof window.Image!=='function'||typeof window.AbortController!=='function'||
    typeof window.Blob!=='function'||typeof window.URL?.createObjectURL!=='function'||typeof window.document?.createElement!=='function')return Promise.resolve(null);
 if(source.startsWith('attachment:')) {
  try{const size=new URL(source).searchParams.get('size');if(size!==null&&(!/^\d+$/.test(size)||Number(size)>2*1024*1024))return Promise.resolve(null);}catch{return Promise.resolve(null);}
 }
 return new Promise(resolve=>{
  let settled=false,objectURL=null,image=null,reader=null;
  const controller=new window.AbortController();
  const finish=value=>{
   if(settled)return;settled=true;clearTimeout(timer);controller.abort();
   try{reader?.cancel()?.catch?.(()=>{});}catch{}
   if(image){image.onload=image.onerror=null;image.src='';}
   if(objectURL)window.URL.revokeObjectURL(objectURL);
   resolve(value);
  };
  const timer=setTimeout(()=>finish(null),Math.max(1,Math.min(500,timeout)));
  void (async()=>{
   try {
    const chunks=[];let size=0,mime;
    if(source.startsWith('data:')) {
      const encoded=source.slice(source.indexOf(',')+1);
      if(!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)||encoded.length%4!==0){finish(null);return;}
      const bytes=Buffer.from(encoded,'base64');
      if(bytes.length>2*1024*1024){finish(null);return;}chunks.push(bytes);
    } else {
      const response=await window.fetch(source,{signal:controller.signal,redirect:'error'});
      if(settled)return;
      const length=Number(response.headers.get('Content-Length')||0);
      if(!response.ok||!Number.isFinite(length)||length>2*1024*1024||!response.body?.getReader){finish(null);return;}
      reader=response.body.getReader();
      while(!settled){const part=await reader.read();if(settled)return;if(part.done)break;size+=part.value.byteLength;if(size>2*1024*1024){finish(null);return;}chunks.push(part.value);}
    }
    if(settled)return;
    const bytes=Buffer.concat(chunks.map(chunk=>Buffer.from(chunk)));
    if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) {
      mime='image/png';
      if(bytes.length<24||bytes.readUInt32BE(16)>4096||bytes.readUInt32BE(20)>4096){finish(null);return;}
    } else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)mime='image/jpeg';
    else if(['GIF87a','GIF89a'].includes(bytes.subarray(0,6).toString('ascii')))mime='image/gif';
    else if(bytes.subarray(0,4).toString('ascii')==='RIFF'&&bytes.subarray(8,12).toString('ascii')==='WEBP')mime='image/webp';
    else {finish(null);return;}
    objectURL=window.URL.createObjectURL(new window.Blob([bytes],{type:mime}));image=new window.Image();
    image.onerror=()=>finish(null);
    image.onload=()=>{
     try{
      if(settled)return;
      const width=image.naturalWidth,height=image.naturalHeight;
      if(!width||!height||width>4096||height>4096){finish(null);return;}
      const scale=Math.min(1,256/width,256/height),canvas=window.document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
      const context=canvas.getContext('2d');if(!context){finish(null);return;}context.drawImage(image,0,0,canvas.width,canvas.height);
      const result=canvas.toDataURL('image/png');
      if(!result.startsWith('data:image/png;base64,')||result.length>349550){finish(null);return;}
      const bytes=Buffer.from(result.slice(22),'base64');
      finish(bytes.length<=262144&&bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?bytes.toString('base64'):null);
     }catch{finish(null);}
    };
    image.src=objectURL;
   }catch{finish(null);}
  })();
 });
}
module.exports={notificationImage};

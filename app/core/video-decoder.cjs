'use strict';
// Short HEVC clips are converted locally in a fresh sandbox and terminable
// Worker. The decoder receives bytes only, never paths, accounts or URLs.
const os=require('node:os'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{types}=require('node:util');
const MAX_BYTES=100*1024*1024,MAX_OUTPUT_BYTES=64*1024*1024,MAX_SECONDS=60,MAX_EDGE=4096,MAX_PIXELS=12000000,MAX_FRAMES=3600;
const EXTENDED_MAX_BYTES=200*1024*1024,EXTENDED_MAX_SECONDS=300,EXTENDED_MAX_FRAMES=18000,EXTENDED_TIMEOUT_MS=300000,MIN_EXTENDED_FREE_BYTES=2*1024*1024*1024;
const TIMEOUT_MS=120000,QUEUE_LIMIT=1,PAGE='app://video-decoder/video.html';
const CSP="default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src 'none'; style-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
const ASSETS=Object.freeze({
 '/video.html':['video.html','text/html; charset=utf-8'], '/video.js':['video.js','text/javascript; charset=utf-8'],
 '/video-worker.js':['video-worker.js','text/javascript; charset=utf-8'],
 '/ffmpeg/ffmpeg-core.js':['ffmpeg/ffmpeg-core.js','text/javascript; charset=utf-8'],
 '/ffmpeg/ffmpeg-core.wasm':['ffmpeg/ffmpeg-core.wasm','application/wasm'],
});
const CODES=new Set(['VIDEO_INVALID','VIDEO_LIMIT','VIDEO_DECODE','VIDEO_ABORT','VIDEO_TIMEOUT','VIDEO_BUSY','VIDEO_MEMORY']);
const typed=Object.getPrototypeOf(Uint8Array.prototype),lengthGet=Object.getOwnPropertyDescriptor(typed,'byteLength').get,
 offsetGet=Object.getOwnPropertyDescriptor(typed,'byteOffset').get,bufferGet=Object.getOwnPropertyDescriptor(typed,'buffer').get;
const sessions=new WeakMap();
class VideoDecodeError extends Error{
 constructor(code){super(code==='VIDEO_MEMORY'?'可用内存不足 2 GiB，暂时无法生成长视频兼容预览。':code==='VIDEO_TIMEOUT'?'本机视频转换超时。':code==='VIDEO_ABORT'?'本机视频转换已取消。':
  code==='VIDEO_LIMIT'?'本机转换仅支持 100 MB、60 秒以内，尺寸不超过 4096 像素的短片。':
  code==='VIDEO_BUSY'?'本机视频转换正在进行，请稍后重试。':'此视频暂时无法在本机转换。可另存原文件后查看。');this.name='VideoDecodeError';this.code=CODES.has(code)?code:'VIDEO_DECODE';}
}
function exactBytes(value,max=MAX_BYTES){
 if(!types.isUint8Array(value))throw new VideoDecodeError('VIDEO_INVALID');
 const length=Reflect.apply(lengthGet,value,[]);if(!length||length>max)throw new VideoDecodeError('VIDEO_LIMIT');
 return Buffer.from(new Uint8Array(Reflect.apply(bufferGet,value,[]),Reflect.apply(offsetGet,value,[]),length));
}
// Parse only bounded ISO BMFF structural fields. No EXIF, names or arbitrary
// metadata strings are exposed. ISO MP4 retains the single-video restriction.
// QuickTime permits bounded auxiliary video tracks: only its first video track
// is selected, matching the worker's explicit -map 0:v:0. QuickTime has a media
// handler under mdia and a separate data handler under minf; these are distinct.
// https://developer.apple.com/documentation/quicktime-file-format/handler_reference_atom
// Structural identification is separate from conversion admission. It never proves that all frames decode.
const MAX_INSPECTION_BYTES=200*1024*1024;
function inspectHevcStructure(input,maxTimingEntries=MAX_FRAMES){
 if(!Buffer.isBuffer(input)||input.length<24||input.length>MAX_INSPECTION_BYTES)return null;
 const b=input,tracks=[];let boxes=0,brand=false,quicktime=false,fragmented=false;
 function duration(at,end){if(at+20>end)return null;const version=b[at];if(![0,1].includes(version))return null;
  const p=at+(version===1?20:12);if(p+(version===1?12:8)>end)return null;const scale=b.readUInt32BE(p),ticks=version===1?Number(b.readBigUInt64BE(p+4)):b.readUInt32BE(p+4);
  return scale&&Number.isSafeInteger(ticks)&&ticks>0?{seconds:ticks/scale,scale,ticks}:null;}
 function walk(start,end,depth,track,parent=''){
  if(depth>6)throw new Error();
  for(let at=start;at<end;){
   if(++boxes>2048||at+8>end)throw new Error();let size=b.readUInt32BE(at),header=8;const type=b.toString('ascii',at+4,at+8);
   if(size===1){if(at+16>end)throw new Error();const n=b.readBigUInt64BE(at+8);if(n>BigInt(end-at))throw new Error();size=Number(n);header=16;}
   if(size===0)size=end-at;if(size<header||at+size>end)throw new Error();const p=at+header,stop=at+size;
   if(type==='ftyp'&&depth===0){if(size>4096||stop-p<8||(stop-p-8)%4)throw new Error();const brands=[b.toString('ascii',p,p+4)];for(let x=p+8;x<stop;x+=4)brands.push(b.toString('ascii',x,x+4));
    quicktime=brands[0]==='qt  ';brand=(quicktime||brands.some(x=>['mp42','mp41','isom','iso2','iso3','iso4','iso5','iso6','M4V '].includes(x)))&&!brands.some(x=>['heic','heix','mif1','msf1','avif','avis'].includes(x));}
   if(type==='moof')fragmented=true;
   if(type==='trak'){if(tracks.length>=16||parent!=='moov')throw new Error();const current={codecs:[],duration:null,frames:0,sampleTicks:0,handler:null,timingRuns:null,compositionRuns:null};tracks.push(current);walk(p,stop,depth+1,current,type);}
   else if(['moov','mdia','minf','stbl'].includes(type))walk(p,stop,depth+1,track,type);
   else if(track&&type==='mdhd'&&parent==='mdia'){if(track.duration)throw new Error();track.duration=duration(p,stop);}
   else if(track&&type==='hdlr'&&parent==='mdia'){if(p+12>stop||track.handler)throw new Error();track.handler=b.toString('ascii',p+8,p+12);}
   else if(track&&type==='stts'&&parent==='stbl'){
    if(p+8>stop)throw new Error();const count=b.readUInt32BE(p+4);if(count>maxTimingEntries||p+8+count*8>stop)throw new Error();
    if(track.timingRuns)throw new Error();track.timingRuns=[];for(let x=0;x<count;x++){const samples=b.readUInt32BE(p+8+x*8),delta=b.readUInt32BE(p+12+x*8);track.timingRuns.push([samples,delta]);if(!samples||!delta)throw new Error();track.frames+=samples;track.sampleTicks+=samples*delta;if(!Number.isSafeInteger(track.sampleTicks)||track.frames>10000000)throw new Error();}
   }else if(track&&type==='ctts'&&parent==='stbl'){if(track.compositionRuns||p+8>stop||![0,1].includes(b[p]))throw new Error();let count=b.readUInt32BE(p+4);if(!count||count>maxTimingEntries||p+8+count*8!==stop)throw new Error();track.compositionRuns=[];for(let i=0;i<count;i++){const at=p+8+i*8,n=b.readUInt32BE(at),o=b[p]===1?b.readInt32BE(at+4):b.readUInt32BE(at+4);if(!n)throw new Error();track.compositionRuns.push([n,o]);}}else if(track&&type==='stsd'){
    if(p+8>stop)throw new Error();const count=b.readUInt32BE(p+4);if(count>16)throw new Error();let x=p+8;
    for(let i=0;i<count;i++){if(x+8>stop)throw new Error();const n=b.readUInt32BE(x),codec=b.toString('ascii',x+4,x+8);if(n<8||x+n>stop)throw new Error();
     track.codecs.push(codec);if(n>=86){track.width=b.readUInt16BE(x+32);track.height=b.readUInt16BE(x+34);}x+=n;
    }
   }at=stop;
  }
 }
 try{walk(0,b.length,0,null);}catch{return null;}
 const videos=tracks.filter(x=>x.handler==='vide');if(!brand||fragmented||!videos.length||(!quicktime&&videos.length!==1)||tracks.some(x=>!x.handler||x.codecs.some(c=>['encv','enca'].includes(c))))return null;const v=videos[0];
 // Presentation span may differ from decode duration for reordered HEVC frames.
 let presentationTicks=v.sampleTicks;
if(v.compositionRuns){
  if(!v.timingRuns||!v.duration?.scale||v.frames<1||v.frames>maxTimingEntries)return null;
  const bound=v.duration.scale*5;
  let j=0,left=v.compositionRuns[0][0],clock=0,lo=Infinity,hi=-Infinity;
  for(const [samples,delta] of v.timingRuns) for(let i=0;i<samples;i++){
    if(!left){j++;if(j>=v.compositionRuns.length)return null;left=v.compositionRuns[j][0];}
    const offset=v.compositionRuns[j][1];
    if(Math.abs(offset)>bound)return null;
    const start=clock+offset;lo=Math.min(lo,start);hi=Math.max(hi,start+delta);clock+=delta;left--;
  }
  if(left!==0||j!==v.compositionRuns.length-1)return null;
  presentationTicks=hi-lo;
}
const seconds=v.duration?.seconds,sampleSeconds=v.duration?.scale?Math.max(presentationTicks,v.sampleTicks)/v.duration.scale:NaN;
const matchSeconds=v.duration?.scale?presentationTicks/v.duration.scale:NaN;
 if(v.codecs.length!==1||!['hvc1','hev1'].includes(v.codecs[0])||!v.width||!v.height||
  !Number.isFinite(seconds)||seconds<=0||!Number.isFinite(sampleSeconds)||sampleSeconds<=0||Math.abs(matchSeconds-seconds)>Math.max(.002,1/v.duration.scale)||v.frames<1)return null;
 return {codec:v.codecs[0],width:v.width,height:v.height,duration:seconds,frames:v.frames,sampleDuration:sampleSeconds};
}
function inspectHevcMp4(input){return inspectForConversion(input,false);}
function inspectExtendedHevcMp4(input){return inspectForConversion(input,true);}
function inspectForConversion(input,extended){
 const info=inspectHevcStructure(input,extended?EXTENDED_MAX_FRAMES:MAX_FRAMES);
 if(!info||input.length>(extended?EXTENDED_MAX_BYTES:MAX_BYTES)||info.width>MAX_EDGE||info.height>MAX_EDGE||info.width*info.height>MAX_PIXELS||info.duration>(extended?EXTENDED_MAX_SECONDS:MAX_SECONDS)||info.sampleDuration>(extended?EXTENDED_MAX_SECONDS:MAX_SECONDS)||info.frames>(extended?EXTENDED_MAX_FRAMES:MAX_FRAMES)||info.frames/info.duration>120)return null;
 const {sampleDuration,...metadata}=info;return metadata;
}
function hevcPreviewInfo(input){
 const info=inspectHevcStructure(input,EXTENDED_MAX_FRAMES);if(!info)return null;
 const limits=[];
 if(input.length>MAX_BYTES)limits.push('size');
 if(info.duration>MAX_SECONDS||info.sampleDuration>MAX_SECONDS)limits.push('duration');
 if(info.width>MAX_EDGE||info.height>MAX_EDGE||info.width*info.height>MAX_PIXELS)limits.push('dimensions');
 if(info.frames>MAX_FRAMES||info.frames/info.duration>120||(!limits.length&&!inspectHevcMp4(input)))limits.push('frames');
 return {...info,byteLength:input.length,limits,canConvert:limits.length===0,canConvertLong:limits.length>0&&!!inspectExtendedHevcMp4(input)};
}
function hevcPlaybackNotice(info){
 if(!info)return null;
 const facts='已识别 HEVC 视频（'+(info.byteLength/1024/1024).toFixed(1)+' MiB、'+info.duration.toFixed(1)+' 秒）。';
 if(info.canConvertLong)return facts+'可手动生成低清兼容预览（最高 640×360、15 帧/秒），可能耗时数分钟，可随时取消，原文件保持不变。';
 if(info.canConvert)return facts+'可在本机生成兼容预览，原文件保持不变。';
 const reason=info.limits.some(x=>x==='size'||x==='duration')?'文件超过内置兼容预览的 100 MiB / 60 秒限制。':'画面尺寸或帧数超过内置兼容预览范围。';
 return facts+'当前播放器无法播放。'+reason+'这不代表文件已损坏；可另存原文件，用支持 HEVC 的本地播放器打开。';
}
function webmResult(payload){
 if(!payload||payload.mime!=='video/webm')throw new VideoDecodeError('VIDEO_DECODE');const bytes=exactBytes(payload.bytes,MAX_OUTPUT_BYTES);
 if(bytes.length<16||!bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))throw new VideoDecodeError('VIDEO_DECODE');
 return {bytes,mime:'video/webm',kind:'video'};
}
function allowedResource(value){try{const u=new URL(value);return u.protocol==='app:'&&u.host==='video-decoder'&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&Object.hasOwn(ASSETS,u.pathname);}catch{return false;}}
function decoderSession(session,appRoot){
 let roots=sessions.get(session);if(!roots){roots=new Map();sessions.set(session,roots);}const root=path.resolve(appRoot);if(roots.has(root))return roots.get(root);
 const decoder=session.fromPartition('weiyue-video-offline-'+crypto.createHash('sha256').update(root).digest('hex').slice(0,16),{cache:false});
 decoder.setPermissionRequestHandler((_,__,cb)=>cb(false));decoder.setPermissionCheckHandler(()=>false);decoder.on('will-download',e=>e.preventDefault());
 decoder.webRequest.onBeforeRequest((details,cb)=>cb({cancel:!allowedResource(details.url)}));
 const verified=new Map();
 decoder.protocol.handle('app',request=>{
  if(request.method!=='GET'||!allowedResource(request.url))return new Response('',{status:404});const asset=ASSETS[new URL(request.url).pathname];
  try{
   let bytes=verified.get(asset[0]);
   if(!bytes){bytes=fs.readFileSync(path.join(root,'decoder',asset[0]));
    if(asset[0].startsWith('ffmpeg/')){
     const manifest=JSON.parse(fs.readFileSync(path.join(root,'decoder/ffmpeg/assets.json'),'utf8'));
     const item=manifest.files?.find(x=>x.path===path.basename(asset[0]));
     if(!item||item.bytes!==bytes.length||item.sha256!==crypto.createHash('sha256').update(bytes).digest('hex'))throw new Error();
    }verified.set(asset[0],bytes);
   }
   return new Response(bytes,{headers:{'Content-Type':asset[1],'Content-Security-Policy':CSP,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'}});
  }catch{return new Response('',{status:404});}
 });roots.set(root,decoder);return decoder;
}
function createVideoDecoder({BrowserWindow,ipcMain,session,appRoot,timeoutMs=TIMEOUT_MS,extendedTimeoutMs=EXTENDED_TIMEOUT_MS,freeMemory=()=>os.freemem()}={}){
 if(typeof BrowserWindow!=='function'||typeof ipcMain?.on!=='function'||typeof ipcMain?.removeListener!=='function'||typeof appRoot!=='string'||!path.isAbsolute(appRoot)||
  !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>TIMEOUT_MS||!Number.isSafeInteger(extendedTimeoutMs)||extendedTimeoutMs<1||extendedTimeoutMs>EXTENDED_TIMEOUT_MS||typeof freeMemory!=='function')throw new VideoDecodeError('VIDEO_INVALID');
 session ||= require('electron').session;if(typeof session?.fromPartition!=='function')throw new VideoDecodeError('VIDEO_INVALID');
 function checkMemory(){let available;try{available=freeMemory();}catch{throw new VideoDecodeError('VIDEO_MEMORY');}if(!Number.isFinite(available)||available<MIN_EXTENDED_FREE_BYTES)throw new VideoDecodeError('VIDEO_MEMORY');}
 const channel='weiyue:video:'+crypto.randomUUID(),queue=[];let active,disposed=false;
 function finish(job,error,value){if(job.settled)return;job.settled=true;clearTimeout(job.timer);job.signal?.removeEventListener('abort',job.onAbort);
  const i=queue.indexOf(job);if(i>=0)queue.splice(i,1);job.bytes=null;if(job.window&&!job.window.isDestroyed())job.window.destroy();
  try{Promise.resolve(job.session?.clearStorageData()).catch(()=>{});}catch{}if(active===job)active=null;error?job.reject(error):job.resolve(value);queueMicrotask(startNext);}
 function startNext(){if(disposed||active||!queue.length)return;const job=queue.shift();if(job.settled){queueMicrotask(startNext);return;}active=job;
  if(job.signal?.aborted){finish(job,new VideoDecodeError('VIDEO_ABORT'));return;}
  try{
   if(job.extended)checkMemory();
   job.session=decoderSession(session,appRoot);const window=new BrowserWindow({show:false,width:32,height:32,skipTaskbar:true,webPreferences:{
    session:job.session,preload:path.join(appRoot,'video-decoder-preload.cjs'),additionalArguments:['--weiyue-video-channel='+channel],contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,backgroundThrottling:false,devTools:false,spellcheck:false}});
   job.window=window;const wc=window.webContents;wc.setWindowOpenHandler(()=>({action:'deny'}));wc.on('will-navigate',e=>e.preventDefault());wc.on('will-attach-webview',e=>e.preventDefault());
   wc.on('render-process-gone',()=>finish(job,new VideoDecodeError('VIDEO_DECODE')));window.on('closed',()=>finish(job,new VideoDecodeError('VIDEO_ABORT')));
   Promise.resolve(window.loadURL(PAGE)).catch(()=>finish(job,new VideoDecodeError('VIDEO_DECODE')));
  }catch(error){finish(job,new VideoDecodeError(error?.code==='VIDEO_MEMORY'?'VIDEO_MEMORY':'VIDEO_DECODE'));}
 }
 const receive=(event,payload)=>{const job=active;if(!job||job.settled||!job.window||event.sender!==job.window.webContents||event.senderFrame!==event.sender.mainFrame||event.senderFrame?.url!==PAGE||!payload||typeof payload!=='object')return;
  if(payload.type==='ready'){if(job.sent)return;job.sent=true;try{event.sender.send(channel,{id:job.id,bytes:job.bytes,extended:job.extended,expectedDuration:job.expectedDuration});job.bytes=null;}catch{finish(job,new VideoDecodeError('VIDEO_DECODE'));}return;}
  if(!job.sent||payload.id!==job.id)return;
  if(payload.type==='error')finish(job,new VideoDecodeError(CODES.has(payload.code)?payload.code:'VIDEO_DECODE'));
  else if(payload.type==='result'){try{finish(job,null,{...webmResult(payload),expectedDuration:job.expectedDuration,extended:job.extended});}catch{finish(job,new VideoDecodeError('VIDEO_DECODE'));}}
 };
 ipcMain.on(channel,receive);
 function decode(value,{signal,allowExtended}={}){
  if(disposed||signal?.aborted)return Promise.reject(new VideoDecodeError('VIDEO_ABORT'));
  if(signal&&(typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))return Promise.reject(new VideoDecodeError('VIDEO_INVALID'));
  const extended=allowExtended===true;
  if((extended&&(active||queue.length))||active?.extended||queue.some(job=>job.extended)||queue.length>=QUEUE_LIMIT)return Promise.reject(new VideoDecodeError('VIDEO_BUSY'));
  let bytes,info;try{if(!['video/mp4','video/quicktime'].includes(value?.mime))throw new VideoDecodeError('VIDEO_INVALID');if(extended)checkMemory();bytes=exactBytes(value.bytes,extended?EXTENDED_MAX_BYTES:MAX_BYTES);info=extended?inspectExtendedHevcMp4(bytes):inspectHevcMp4(bytes);if(!info)throw new VideoDecodeError('VIDEO_LIMIT');}catch(error){return Promise.reject(error);}
  return new Promise((resolve,reject)=>{const job={id:crypto.randomUUID(),bytes,extended,expectedDuration:info.duration,signal,resolve,reject,settled:false};job.onAbort=()=>finish(job,new VideoDecodeError('VIDEO_ABORT'));
   job.timer=setTimeout(()=>finish(job,new VideoDecodeError('VIDEO_TIMEOUT')),extended?extendedTimeoutMs:timeoutMs);signal?.addEventListener('abort',job.onAbort,{once:true});queue.push(job);if(signal?.aborted)job.onAbort();else startNext();});
 }
 function close(){const all=[...queue];if(active)all.push(active);for(const job of all)finish(job,new VideoDecodeError('VIDEO_ABORT'));}
 return {decode,close,closeAll:close,dispose(){disposed=true;close();ipcMain.removeListener(channel,receive);}};
}
module.exports={inspectExtendedHevcMp4,EXTENDED_MAX_BYTES,EXTENDED_MAX_SECONDS,EXTENDED_MAX_FRAMES,EXTENDED_TIMEOUT_MS,MIN_EXTENDED_FREE_BYTES,createVideoDecoder,VideoDecodeError,inspectHevcMp4,hevcPreviewInfo,hevcPlaybackNotice,MAX_INSPECTION_BYTES,exactBytes,webmResult,allowedResource,MAX_BYTES,MAX_OUTPUT_BYTES,MAX_SECONDS,MAX_EDGE,MAX_PIXELS,MAX_FRAMES,TIMEOUT_MS,QUEUE_LIMIT,PAGE,CSP};

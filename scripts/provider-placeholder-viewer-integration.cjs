
'use strict';
// A verified upstream fixture is supplied locally, never bundled. Use a real,
// hidden Electron window and the same renderer/preload/IPC as "View original".
const assert = require('node:assert/strict'), fs = require('node:fs');
const path = require('node:path'), os = require('node:os');
const {pathToFileURL} = require('node:url');
const {app, BrowserWindow, ipcMain, protocol, net, session} = require('electron');
const {createImageViewer} = require('../app/core/image-viewer.cjs');
const {isWeiboImagePlaceholder,fetchImage} = require('../app/core/media.cjs');
const sample = fs.readFileSync(process.env.WEIYUE_PROVIDER_PLACEHOLDER_FIXTURE);
const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'weiyue-157-placeholder-ui-'));
const tiny=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const official='https://upload.api.weibo.com/2/mss/msget?fid=123&source=209678993&imageType=origin';
const source = 'app://media/' + 'a'.repeat(32) + '/test/1/message/0/original';
const output=path.join(dataPath,'saved.gif');
const appRoot=path.resolve(__dirname,'../app');
let count=0, dialogCalls=0, externalRequests=0;
app.setPath('userData', dataPath);
protocol.registerSchemesAsPrivileged([{scheme:'app',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
function HiddenWindow(opts) {
  const w=new BrowserWindow({...opts,focusable:false,webPreferences:{...opts.webPreferences,backgroundThrottling:false}});
  w.show=()=>{}; w.focus=()=>{};
  return w;
}
async function poll(w, expr, error) {
  for(let i=0;i<200;i++){
    if(await w.webContents.executeJavaScript(expr))return;
    await new Promise(r=>setTimeout(r,25));
  }
  throw Error(error);
}
app.whenReady().then(async()=>{
  protocol.handle('app',req=>{
    const u=new URL(req.url);
    if(u.host!=='local'||!['/image-viewer.html','/image-viewer.js','/image-viewer.css'].includes(u.pathname))return new Response('',{status:404});
    return net.fetch(pathToFileURL(path.join(appRoot,'renderer',u.pathname.slice(1))).href);
  });
  session.defaultSession.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(_d,cb)=>{externalRequests++;cb({cancel:true});});
  const viewer=createImageViewer({BrowserWindow:HiddenWindow,ipcMain,appRoot,getOwner:()=> 'placeholder-test',
    dialog:{showSaveDialog:async()=>{dialogCalls++;return {filePath:output};}},
    readImage:async()=>{
      const image=await fetchImage({url:official,fetch:async()=>new Response(++count===1?sample:tiny,{headers:{'content-type':'image/gif'}})});
      if(isWeiboImagePlaceholder(official,image))throw Object.assign(new Error('synthetic transport'),{code:'MEDIA_PLACEHOLDER'});
      return image;
    }});
  await viewer.open({source,title:'测试原图'});
  const w=BrowserWindow.getAllWindows()[0];
  assert.equal(w.isVisible(),false);
  assert.equal(w.webContents.getLastWebPreferences().sandbox,true);
  await poll(w, '!document.getElementById("retry").hidden && document.getElementById("save").disabled && document.getElementById("status").textContent.includes("占位图")', 'placeholder was not shown as an explicit error');
  assert.equal(await w.webContents.executeJavaScript('document.getElementById("image").hidden'),true);
  assert.equal(dialogCalls,0); assert.equal(count,1);
  await w.webContents.executeJavaScript('document.getElementById("retry").click()');
  await poll(w, '!document.getElementById("image").hidden && document.getElementById("image").naturalWidth===1 && !document.getElementById("save").disabled', 'retry did not display the legitimate tiny GIF');
  await w.webContents.executeJavaScript('document.getElementById("save").click()');
  await poll(w, 'document.getElementById("save-status").textContent.includes("saved.gif")', 'original save was not acknowledged');
  assert.deepEqual(fs.readFileSync(output),tiny);
  assert.equal(count,2);assert.equal(dialogCalls,1);assert.equal(externalRequests,0);
  console.log(JSON.stringify({status:'PASS',placeholder:true,retry:true,tinyGifSavedExact:true,network:externalRequests,foreground:false}));
  viewer.dispose();
  app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});

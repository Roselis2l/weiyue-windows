'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {_electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(__dirname,'..'),exe=path.resolve(process.argv[2]);
const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'weiyue-find-in-chat-'));
const {Store}=require(path.join(path.dirname(exe),'resources','app','app','core','store.cjs'));
const store=new Store(path.join(dataDir,'accounts'));
const account='import-find-in-chat',group='9007199254741999101',other='9007199254741999102';
const id=i=>String(9007199254742100000n+BigInt(i));
const msgs=Array.from({length:240},(_,i)=>({id:id(i),groupId:group,senderId:'81',senderName:'合成成员',time:1792530000000+i*60000,
  text:i===5||i===205?'定位演练关键词 相同文本':i===217?'定位演练关键词 系统通知':('上下文第 '+i+' 条'),
  ...(i===217?{systemNotice:{kind:'weibo-system',type:1,subType:101}}:{})}));
msgs.push({id:id(501),groupId:other,senderId:'81',senderName:'合成成员',time:1792530000000,text:'定位演练关键词 别的群'});
store.ensureAccount({id:account,name:'定位演练',kind:'import'});
store.mergeMessages(account,[{id:group,name:'定位演练甲群',selected:true},{id:other,name:'定位演练乙群',selected:true}],msgs,{history:true});
store.update(account,s=>{s.settings.autoSyncEnabled=false;s.readPositions[group]=id(12);s.readStates[group]={anchorId:id(12),anchorOffset:0,atBottom:false,readThroughId:id(11),unreadIds:Array.from({length:228},(_,i)=>id(i+12)),updatedAt:100};});
fs.writeFileSync(path.join(dataDir,'preferences.json'),JSON.stringify({activeId:account}));
const action='[data-action="find-in-chat"]',card=i=>'article[data-message-id="'+id(i)+'"]';
let app;
(async()=>{
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 app=await _electron.launch({executablePath:exe,args:['--data-dir='+dataDir],cwd:root,env,timeout:45000});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(15000);
 const state=()=>page.evaluate(()=>window.api.call('state'));
 await page.locator('#message-search').waitFor();assert.equal((await state()).account.id,account);
 assert.equal(await app.evaluate(({app})=>app.getVersion()),'1.1.67');
 assert.equal(await page.locator(action).count(),0);
 const search=async()=>{
  await page.locator('#message-search').fill('定位演练关键词');
  await page.locator('#message-search').press('Enter');
  await page.waitForFunction(sel=>document.querySelectorAll(sel).length===3,action);
  assert.equal(await page.locator('article[data-message-id]').count(),3);
  assert.equal(await page.locator(card(501)).count(),0);
  assert.deepEqual(await page.locator(action).allTextContents(),['Find in Chat','Find in Chat','Find in Chat']);
 };
 const jump=async(i,keyboard=false)=>{
  const ctl=page.locator(card(i)+' '+action);
  if(keyboard){await ctl.focus();await ctl.press('Enter');}else await ctl.click();
  const sel=card(i)+'.target';await page.locator(sel).waitFor();
  await page.waitForFunction(({sel,id})=>{
   const card=document.querySelector(sel),box=document.getElementById('message-scroll')?.getBoundingClientRect(),r=card?.getBoundingClientRect();
   return !!box && !!r && document.activeElement?.dataset.messageId===id && r.bottom>box.top && r.top<box.bottom;
  },{sel,id:id(i)});
  assert.equal(await page.locator('#message-search').inputValue(),'');
  assert.equal(await page.locator(action).count(),0);
  assert.equal(await page.locator(card(i-1)).count(),1);assert.equal(await page.locator(card(i+1)).count(),1);
  assert.equal((await state()).readStates[group].readThroughId,id(11));
  console.log('PASS exact focus, visible context and unchanged read boundary for result '+i);
 };
 await search();await jump(205);
 await search();assert.equal(await page.locator(card(217)+'.message-system').count(),1);await jump(217,true);
 assert.equal(await page.locator(card(217)).evaluate(el=>Array.from(el.childNodes).filter(n=>n.nodeType===3).map(n=>n.textContent.trim()).filter(Boolean).join('|')),'');
 await page.locator(card(217)+' .system-notice-toggle').click();
 await page.locator(card(217)+' .system-notice-full').waitFor();
 assert.match(await page.locator(card(217)+' .system-notice-full').textContent(),/定位演练关键词 系统通知/);
 await search();await jump(5,true);
 assert.deepEqual(errors,[]);
 console.log('PASS group scope, all result types, duplicate content, pagination and keyboard');
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{if(app)await app.close();});

'use strict';
const {contextBridge,ipcRenderer} = require('electron');
const layoutActions=['layout.get','layout.save'];
const actions = new Set(['browser.get','browser.save','startup.get','startup.save','state','account.switch','demo','groups.select','sync','sync.status','sync.configure','sync.offline.configure','messages.query','messages.locate','messages.enrich','image.open','attachment.open','attachment.download','messages.autoCleanup.get','messages.autoCleanup.preview','messages.autoCleanup.save','messages.historyRecovery.preview','messages.historyRecovery.apply','messages.cleanup.info','messages.cleanup.preview','messages.cleanup.apply','messages.cleanup.status','messages.trash.list','messages.trash.restore','messages.trash.purge.preview','messages.trash.purge.apply','members.list','read.set','important.set','bookmark.add','bookmark.list','bookmark.remove','import','export.bookmarks','summary.preview','summary.local','summary.ai.prepare','summary.ai.discard','summary.ai.cancel','summary.ai','summary.list','summary.delete.preview','summary.delete','summary.export','settings.save','ai.providers','settings.ai.save','settings.appearance.save','login.open','login.complete','login.status','login.cancel','logout','notion.targets','notion.preview','notion.export','external.open','window.closeReady']);
contextBridge.exposeInMainWorld('api',Object.freeze({call:async(action,payload={})=>{
  if (!actions.has(action)&&!layoutActions.includes(action)) throw new Error('不支持的操作');
  const result=await ipcRenderer.invoke('weiyue:call',action,payload);
  if(!result.ok) throw new Error(result.error);
  return result.value;
},onSystemTheme:callback=>{
  if(typeof callback!=='function')throw new Error('回调无效');
  const listener=(_event,dark)=>{if(typeof dark==='boolean')callback(dark);};
  ipcRenderer.on('weiyue:system-theme',listener);
  return()=>ipcRenderer.removeListener('weiyue:system-theme',listener);
},onBeforeClose:callback=>{if(typeof callback!=='function')throw new Error('回调无效');const listener=()=>callback();ipcRenderer.on('weiyue:before-close',listener);return()=>ipcRenderer.removeListener('weiyue:before-close',listener);}}));

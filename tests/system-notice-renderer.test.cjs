'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const full=fs.readFileSync(require.resolve('../app/renderer/app.js'),'utf8');
function block(name) {
 const start=full.indexOf('function '+name+'(');
 const end=full.indexOf('\n}',start);
 assert.ok(start>=0&&end>start,name);
 return full.slice(start,end+2);
}
function make(keyword){
 const model={selected:new Set(),filters:{keyword},groupId:'5'};
 class El {
  constructor(tag,attrs={},...children){this.tag=tag;this.attrs=attrs;this.children=[];this.append(...children.filter(x=>x!==null&&x!==undefined&&x!==false));}
  append(...children){for(const child of children)this.children.push(child instanceof El?child:String(child));}
  replaceChildren(...children){this.children=[];this.append(...children);}
 }
 const node=(...args)=>new El(...args);
 const button=(label,fn,cls,attrs={})=>new El('button',{...attrs,class:cls,fn},label);
 const ctx={node,button,model,fmt:()=> '08:39',bindMessageAffordance:()=>{},renderMessageContent:m=>new El('div',{},m.text)};
 vm.createContext(ctx);
 vm.runInContext(block('findInChatButton')+'\n'+block('systemNoticeCard'),ctx);
 return ctx.systemNoticeCard({id:'7',senderId:'0',time:1,text:'合成系统通知'});
}
test('unfiltered system notice never renders a null text node',()=>{
 const el=make('');
 assert.equal(el.children.length,2);
 assert.equal(el.children[1].children[0].children[0],'合成系统通知');
 assert.equal(el.children.some(x=>x==='null'||x==='undefined'),false);
});
test('filtered system notice preserves Find in Chat',()=>{
 const el=make('系统');
 assert.equal(el.children.length,3);
 assert.equal(el.children[2].attrs['data-action'],'find-in-chat');
 assert.equal(el.children[2].children[0],'Find in Chat');
});
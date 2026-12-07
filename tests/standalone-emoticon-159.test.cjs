'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {resolveStandaloneEmoticonUrl,standaloneEmoticonsForMessage}=require('../app/core/standalone-emoticons.cjs');
const {publicMessage}=require('../app/core/message-recalls.cjs');
const HTTP='http://t.cn/RgFEAlt', HTTPS='https://t.cn/RgFEAlt';
const PAGE='https://photo.weibo.com/h5/comment/compic_id/1022:2305976005EGbicly1ftcu7pkuntg30740740td?emoticon=1';
const OLD='http://t.cn/RgFE2Px';
function record(text){return {id:'90071992547413001',groupId:'synthetic-1',senderId:'synthetic-1',time:1795697037000,text};}
test('the archived short-link token and its exact confirmed official page have the same standalone target',()=>{
  const text=HTTP+'。'+PAGE+' '+HTTPS+' '+HTTP+' '+OLD;
  const m=record(text),before=JSON.stringify(m), projected=standaloneEmoticonsForMessage(m);
  assert.deepEqual(projected.map(x=>x.sourceUrl),[HTTP,PAGE,HTTPS,OLD]);
  const actual=projected[0];
  for(const alias of [HTTP,PAGE,HTTPS]){
    assert.deepEqual(resolveStandaloneEmoticonUrl(alias),{...actual,sourceUrl:alias});
  }
  assert.equal(actual.pageUrl,PAGE);
  assert.equal(actual.originalUrl,actual.url);
  assert.equal(actual.url,'https://wx1.sinaimg.cn/bmiddle/005EGbicly1ftcu7pkuntg30740740td.gif');
  assert.deepEqual([actual.width,actual.height],[256,256]);
  assert.notEqual(projected[3].url,actual.url);
  assert.equal(resolveStandaloneEmoticonUrl(actual.url),null);
  assert.equal(JSON.stringify(m),before);
});
test('the new exact rule does not classify unknown identifiers, aliases, altered authorities or private/deleted context',()=>{
  for(const url of [
    HTTP.replace('RgFEAlt','RgFEAlu'),HTTPS+'?x=1',HTTP.replace('t.cn','t.cn:80'),
    PAGE.replace('1022:','1022%3A'),PAGE.replace('photo.weibo.com','photo.weibo.com:443'),
    PAGE.replace('photo.weibo.com','photo.weibo.com.evil.example'),
    PAGE.replace('photo.weibo.com','photo.weibo.com@evil.example'),PAGE+'#view',
    PAGE.replace('emoticon=1','emoticon=0'),PAGE+'&other=1',PAGE.replace('40740td','40741td')
  ]) assert.equal(resolveStandaloneEmoticonUrl(url),null,url);
  const m=record(HTTP),deleted={...m,localDeletion:{batchId:'synthetic'}};
  const recall={state:'withdrawn',protocol:'weibo-group-344',observedAt:m.time+1000};
  assert.deepEqual(standaloneEmoticonsForMessage(deleted),[]);
  assert.deepEqual(standaloneEmoticonsForMessage({...m,contentUnavailable:true}),[]);
  assert.deepEqual(standaloneEmoticonsForMessage(publicMessage({...m,recall})),[]);
  assert.deepEqual(standaloneEmoticonsForMessage({...record('ordinary'),sharedPost:{text:HTTP}}),[]);
});

test('the 1.1.58 verified alias remains supported',()=>{assert.equal(resolveStandaloneEmoticonUrl('http://t.cn/A6HoWyT5')?.url,'https://wx1.sinaimg.cn/bmiddle/002XJY2Tly8hpzhtfhr2jg6074074wjm02.gif');});

'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fetchImage,MAX_GROUP_IMAGE_BYTES}=require('../app/core/media.cjs');
const mss='https://upload.api.weibo.com/2/mss/msget?fid=123&source=209678993&imageType=origin';
test('default limit remains 20 MiB; chat accepts bounded larger image data',async()=>{
  const payload=Buffer.alloc(21*1024*1024);
  payload.set([255,216,255]);
  const fetch=async()=>new Response(payload,{headers:{'content-type':'image/jpeg','content-length':String(payload.length)}});
  await assert.rejects(fetchImage({url:mss,fetch}),{code:'MEDIA_TOO_LARGE'});
  const img=await fetchImage({url:mss,fetch,maxBytes:MAX_GROUP_IMAGE_BYTES,allowLargeChatImage:true});
  assert.equal(img.bytes.length,payload.length);
  await assert.rejects(fetchImage({url:'https://wx1.sinaimg.cn/large/123.jpg',fetch,maxBytes:MAX_GROUP_IMAGE_BYTES,allowLargeChatImage:true}),{code:'MEDIA_CONFIG'});
  await assert.rejects(fetchImage({url:mss,fetch,maxBytes:MAX_GROUP_IMAGE_BYTES+1,allowLargeChatImage:true}),{code:'MEDIA_CONFIG'});
  await assert.rejects(fetchImage({url:mss,maxBytes:MAX_GROUP_IMAGE_BYTES,allowLargeChatImage:true,fetch:async()=>new Response(payload.subarray(0,5),{headers:{'content-type':'image/jpeg','content-length':String(MAX_GROUP_IMAGE_BYTES+1)}})}),{code:'MEDIA_TOO_LARGE'});
});

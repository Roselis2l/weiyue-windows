'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), crypto = require('node:crypto');
const { AccountSessionRegistry } = require('../app/core/account-session.cjs');
const { safeImageUrl, isWeiboImagePlaceholder, MAX_GROUP_IMAGE_BYTES } = require('../app/core/media.cjs');
const editionPolicy = require('../app/core/edition-policy.cjs');
const { BoundedMediaCache } = require('../app/core/bounded-media-cache.cjs');
const { normalizeSource: normalizeAttachmentSource } = require('../app/core/attachment-viewer.cjs');

// Exercise the actual protocol handler with fake storage, sessions and image
// transport. Loading the Electron entry point itself would open a real app.
const source = fs.readFileSync(path.join(__dirname, '../app/main.cjs'), 'utf8');
const handler = source.slice(source.indexOf('async function serveImage('), source.indexOf('async function enrichMessages('));
const observe = source.slice(source.indexOf('function observeContent('), source.indexOf('function setActive('));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const image = { bytes: Buffer.from([137, 80, 78, 71]), mime: 'image/png' };
function fixture({ kind = 'import', accountSession, fetchImage, fetchAttachment=async()=>{throw Error('Unexpected attachment read');}, createHeifDecoder = () => { throw new Error('Unexpected HEIC decoder'); } }) {
  const state = { account: { id:'weibo-test',kind }, bookmarks:[],summaries:[],exports:{}, messages: Array.from({ length: 105 }, (_, i) => ({
    id: String(i + 1), groupId: 'g', images: [{ url: 'https://wx1.sinaimg.cn/large/' + (i + 1) + '.jpg' }],
  })) };
  const closed={images:0,attachments:0,downloads:0};
  const scope = {
    activeId: 'weibo-test', accountEpoch: 0, mediaEpoch:0,contentRevision:0,revision:0,observedContent:new Map(),
    store: { get: () => state, getSnapshot: () => state,getVisibleSnapshot:()=>editionPolicy.projectAccount(state),contentEpoch:()=>editionPolicy.contentEpoch(state) }, Response, URL, AbortController,
    safeImageUrl, isWeiboImagePlaceholder, MAX_GROUP_IMAGE_BYTES, session: { defaultSession: {} }, imageCache: new Map(), imageJobs: new Map(),
    attachmentCache:new BoundedMediaCache(64*1024*1024),normalizeAttachmentSource,resolveAttachment:async value=>value,fetchAttachment,
    imageViewer:{closeAll:()=>closed.images++},attachmentViewer:{closeAll:()=>closed.attachments++,closeInvalid:()=>closed.attachments++},attachmentDownload:{cancelAll:()=>closed.downloads++},activeAi:null,aiPreviews:new Map(),summaryDeletePreviews:new Map(),
    cachedImageBytes: 0, activeImages: 0, imageWaiters: [], fetchImage, accountSession, imageRequest() {}, closing: () => false,
    heifDecoder: null, createHeifDecoder, BrowserWindow: class {}, ipcMain: {}, __dirname: path.resolve(__dirname, '../app'),
    mediaToken: id => crypto.createHash('sha256').update(id).digest('hex').slice(0, 32),
  };
  vm.createContext(scope);
  vm.runInContext(observe+'function account(){observeContent();return store.getVisibleSnapshot(activeId);}\n'+handler + ';globalThis.run=serveImage;', scope);
  scope.request = n => scope.run({ method: 'GET' }, new URL('app://media/' + scope.mediaToken(scope.activeId) + '/g/' + n + '/message/0/preview'));
  scope.original = n => scope.run({ method: 'GET' }, new URL('app://media/' + scope.mediaToken(scope.activeId) + '/g/' + n + '/message/0/original'), true);
  scope.state=state;scope.closed=closed;
  scope.attachmentSource=n=>'app://attachment/'+scope.mediaToken(scope.activeId)+'/g/'+n+'/0';
  return scope;
}

test('a full image queue rejects without poisoning later retries or leaking jobs', async () => {
  const gate = deferred(); let fetched = 0, running = 0, peak = 0;
  const f = fixture({ fetchImage: async () => { fetched++; running++; peak = Math.max(peak, running); await gate.promise; running--; return image; } });
  const tasks = Array.from({ length: 105 }, (_, i) => f.request(i + 1));
  await settle();
  assert.equal((await tasks[104]).status, 502);
  assert.equal(f.imageJobs.size, 104);
  gate.resolve();
  const results = await Promise.all(tasks);
  assert.equal(results.filter(result => result.status === 200).length, 104);
  assert.equal(f.imageJobs.size, 0);
  assert.equal(f.activeImages, 0);
  assert.equal(peak, 4);
  assert.equal((await f.request(105)).status, 200);
  assert.equal(fetched, 105);
});

test('first parallel images share the same restored session and all load successfully', async () => {
  const gate = deferred(); let created = 0;
  const registry = new AccountSessionRegistry({ createSession: () => { created++; return { cookies: { set: () => gate.promise } }; },
    readCookies: () => [{ domain: '.weibo.com', name: 'mock', value: 'mock-only' }], officialUrl: () => true });
  const f = fixture({ kind: 'weibo', accountSession: (id, options) => registry.restore(id, options), fetchImage: async () => image });
  const tasks = [1, 2, 3, 4].map(n => f.request(n));
  assert.equal(created, 1);
  gate.resolve();
  assert.deepEqual((await Promise.all(tasks)).map(result => result.status), [200, 200, 200, 200]);
  assert.equal(f.imageJobs.size, 0);
});

test('canceling all images during restoration prevents a late session cache and image request', async () => {
  const gate = deferred(); let fetched = 0;
  const registry = new AccountSessionRegistry({ createSession: () => ({ cookies: { set: () => gate.promise } }),
    readCookies: () => [{ domain: '.weibo.com', name: 'mock', value: 'mock-only' }], officialUrl: () => true });
  const f = fixture({ kind: 'weibo', accountSession: (id, options) => registry.restore(id, options), fetchImage: async () => { fetched++; return image; } });
  const tasks = [1, 2, 3, 4].map(n => f.request(n));
  f.accountEpoch++;
  f.mediaEpoch++;
  for (const job of f.imageJobs.values()) job.controller.abort();
  gate.resolve();
  assert.ok((await Promise.all(tasks)).every(result => result.status === 502));
  assert.equal(registry.sessions.size, 0);
  assert.equal(registry.flights.size, 0);
  assert.equal(fetched, 0);
  assert.equal(f.imageJobs.size, 0);
});

test('account changes abort active images and drain queued jobs without fetching or caching them', async () => {
  let fetched = 0;
  const f = fixture({ fetchImage: ({ signal }) => { fetched++; return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Canceled')), { once: true })); } });
  const tasks = [1, 2, 3, 4, 5, 6].map(n => f.request(n));
  f.accountEpoch++;
  f.mediaEpoch++;
  for (const job of f.imageJobs.values()) job.controller.abort();
  assert.ok((await Promise.all(tasks)).every(result => result.status === 502));
  assert.equal(fetched, 4);
  assert.equal(f.imageCache.size, 0);
  assert.equal(f.imageJobs.size, 0);
  assert.equal(f.imageWaiters.length, 0);
  assert.equal(f.activeImages, 0);
});

const heicBytes = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 104, 101, 105, 99,
  0, 0, 0, 0, 109, 105, 102, 49, 104, 101, 105, 120]);
const heicImage = { bytes: heicBytes, mime: 'image/heic' };

test('HEIC media explicitly opts in, responds with PNG, and exposes original only to internal viewer access', async () => {
  let fetches = 0, decodes = 0, creates = 0;
  let observedOptions, decoderOptions;
  const f = fixture({
    fetchImage: async options => { fetches++; observedOptions = options; return heicImage; },
    createHeifDecoder: options => {
      creates++; decoderOptions = options;
      return { decode: async (bytes, options) => {
        decodes++; assert.equal(bytes, heicBytes); assert.equal(options.signal, observedOptions.signal);
        return image;
      } };
    },
  });
  const response = await f.request(1);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image.bytes);
  assert.equal(observedOptions.allowHeif, true);
  assert.equal(observedOptions.signal instanceof AbortSignal, true);
  assert.equal(decoderOptions.BrowserWindow, f.BrowserWindow);
  assert.equal(decoderOptions.ipcMain, f.ipcMain);
  assert.equal(decoderOptions.session, f.session);
  assert.equal(decoderOptions.appRoot, f.__dirname);
  const value = await f.original(1);
  assert.equal(value.mime, 'image/png'); assert.deepEqual(value.bytes, image.bytes);
  assert.equal(value.original.mime, 'image/heic'); assert.deepEqual(value.original.bytes, heicBytes);
  assert.equal(fetches, 1); assert.equal(decodes, 1); assert.equal(creates, 1);
  assert.equal(f.cachedImageBytes, image.bytes.length + heicBytes.length);
  assert.equal(f.imageCache.size, 1); assert.equal(f.imageJobs.size, 0);
});

test('parallel preview and original accesses share the HEIC decode, while separate images reuse the decoder', async () => {
  let fetches = 0, decodes = 0, creates = 0;
  const gate = deferred();
  const f = fixture({
    fetchImage: async () => { fetches++; return heicImage; },
    createHeifDecoder: () => { creates++; return { decode: async () => { decodes++; await gate.promise; return image; } }; },
  });
  const preview = f.request(1), original = f.original(1);
  await settle();
  assert.equal(fetches, 1); assert.equal(decodes, 1); assert.equal(creates, 1);
  gate.resolve();
  assert.equal((await preview).status, 200); assert.equal((await original).original.mime, 'image/heic');
  assert.equal((await f.request(2)).status, 200);
  assert.equal(fetches, 2); assert.equal(decodes, 2); assert.equal(creates, 1);
  assert.equal(f.cachedImageBytes, 2 * (image.bytes.length + heicBytes.length));
});

test('ordinary raster images avoid decoder creation and retain existing bytes and response type', async () => {
  let creates = 0;
  const f = fixture({
    fetchImage: async options => { assert.equal(options.allowHeif, true); return image; },
    createHeifDecoder: () => { creates++; throw new Error('Should not decode PNG'); },
  });
  const response = await f.request(1);
  assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image.bytes);
  const value = await f.original(1);
  assert.equal(value.original, undefined);
  assert.equal(creates, 0); assert.equal(f.cachedImageBytes, image.bytes.length);
});

test('HEIC cache eviction accounts for both decoded display and downloaded original bytes', async () => {
  const largeOriginal = { bytes: Buffer.alloc(20 * 1024 * 1024), mime: 'image/heic' };
  const display = { bytes: Buffer.alloc(40 * 1024 * 1024), mime: 'image/png' };
  const raster = { bytes: Buffer.alloc(8 * 1024 * 1024), mime: 'image/png' };
  const f = fixture({
    fetchImage: async ({url}) => url.includes('/1.jpg') ? largeOriginal : raster,
    createHeifDecoder: () => ({ decode: async () => display }),
  });
  await f.original(1);
  assert.equal(f.cachedImageBytes, 60 * 1024 * 1024);
  assert.equal(f.imageCache.size, 1);
  await f.original(2);
  assert.equal(f.cachedImageBytes, 8 * 1024 * 1024);
  assert.equal(f.imageCache.size, 1);
  assert.equal([...f.imageCache.keys()].some(key => key.endsWith('/1.jpg')), false);
  assert.equal([...f.imageCache.keys()].some(key => key.endsWith('/2.jpg')), true);
});

test('HEIC display plus original over the 64 MiB cache budget is returned for this access without caching', async () => {
  const display = { bytes: Buffer.alloc(64 * 1024 * 1024), mime: 'image/png' };
  let fetches = 0, decodes = 0;
  const f = fixture({
    fetchImage: async () => { fetches++; return heicImage; },
    createHeifDecoder: () => ({ decode: async () => { decodes++; return display; } }),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const value = await f.original(1);
    assert.equal(value.bytes, display.bytes); assert.equal(value.original.bytes, heicBytes);
    assert.equal(f.imageCache.size, 0); assert.equal(f.cachedImageBytes, 0); assert.equal(f.imageJobs.size, 0);
  }
  assert.equal(fetches, 2); assert.equal(decodes, 2);
});

test('account change during HEIC decode rejects late display and leaves no original or display cached', async () => {
  const gate = deferred(); let decodeSignal;
  const f = fixture({
    fetchImage: async () => heicImage,
    createHeifDecoder: () => ({ decode: async (_bytes, {signal}) => { decodeSignal = signal; return gate.promise; } }),
  });
  const pending = f.original(1);
  await settle(); assert.ok(decodeSignal);
  f.accountEpoch++; f.mediaEpoch++;f.activeId = 'another-account';
  for (const job of f.imageJobs.values()) job.controller.abort();
  gate.resolve(image);
  assert.equal((await pending).status, 502); assert.equal(decodeSignal.aborted, true);
  assert.equal(f.imageCache.size, 0); assert.equal(f.cachedImageBytes, 0); assert.equal(f.imageJobs.size, 0);
  assert.equal(f.activeImages, 0);
});

test('HEIC decode failure cleans the job and an explicit later access can retry without leaking details', async () => {
  let decodes = 0, fetches = 0;
  const f = fixture({
    fetchImage: async () => { fetches++; return heicImage; },
    createHeifDecoder: () => ({ decode: async () => {
      if (++decodes === 1) throw new Error('private image body and credential');
      return image;
    } }),
  });
  const failed = await f.request(1);
  assert.equal(failed.status, 502); assert.doesNotMatch(await failed.text(), /private|credential/);
  assert.equal(f.imageCache.size, 0); assert.equal(f.imageJobs.size, 0); assert.equal(f.activeImages, 0);
  assert.equal((await f.request(1)).status, 200);
  assert.equal(fetches, 2); assert.equal(decodes, 2); assert.equal(f.imageCache.size, 1);
});

const withdrawn=()=>({state:'withdrawn',protocol:'weibo-group-344',observedAt:1793000000000});
test('withdrawal invalidates open media and blocks an already cached image before transport or cache access',async()=>{
 let reads=0;const f=fixture({fetchImage:async()=>{reads++;return image;}});
 assert.equal((await f.request(1)).status,200);assert.equal(f.imageCache.size,1);
 f.state.messages[0].recall=withdrawn();
 assert.equal((await f.request(1)).status,404);assert.equal(reads,1);
 assert.equal(f.mediaEpoch,1);assert.equal(f.contentRevision,1);
 assert.deepEqual(f.closed,{images:1,attachments:1,downloads:1});
 assert.equal(f.imageCache.size,0,'Public withdrawal clears retained bytes as well as blocking the old source');
});
test('withdrawal while an image response is pending rejects late bytes and never populates the cache',async()=>{
 const gate=deferred(),f=fixture({fetchImage:async()=>gate.promise});const pending=f.original(1);await settle();
 f.state.messages[0].recall=withdrawn();f.observeContent();gate.resolve(image);
 assert.equal((await pending).status,502);assert.equal(f.imageCache.size,0);assert.equal(f.imageJobs.size,0);assert.equal(f.activeImages,0);
});
test('withdrawal prevents a cached PDF from escaping through its old account-bound attachment source',async()=>{
 let reads=0;const value={kind:'pdf',mime:'application/pdf',name:'synthetic.pdf',bytes:Buffer.from('%PDF-1.7\n')};
 const f=fixture({fetchAttachment:async()=>{reads++;return value;}});
 f.state.messages[0].attachments=[{kind:'pdf',fid:'127001',state:'ready',name:'synthetic.pdf',mime:'application/pdf',url:'https://upload.api.weibo.com/2/mss/msget?fid=127001'}];
 const src=f.attachmentSource(1);assert.equal(await f.readStoredAttachment(src),value);assert.equal(await f.readStoredAttachment(src),value);assert.equal(reads,1);
 f.state.messages[0].recall=withdrawn();await assert.rejects(f.readStoredAttachment(src),/附件记录不存在/);
 assert.equal(reads,1);assert.equal(f.attachmentCache.items.size,0);assert.equal(f.closed.attachments,1);
});
test('withdrawal during PDF download refuses the pending original and does not prime its memory cache',async()=>{
 const gate=deferred(),f=fixture({fetchAttachment:async()=>gate.promise});
 f.state.messages[0].attachments=[{kind:'pdf',fid:'127002',state:'ready',name:'synthetic.pdf',mime:'application/pdf',url:'https://upload.api.weibo.com/2/mss/msget?fid=127002'}];
 const pending=f.readStoredAttachment(f.attachmentSource(1));await settle();
 f.state.messages[0].recall=withdrawn();f.observeContent();gate.resolve({kind:'pdf',mime:'application/pdf',name:'synthetic.pdf',bytes:Buffer.from('%PDF-1.7\n')});
 await assert.rejects(pending,/附件读取已取消/);assert.equal(f.attachmentCache.items.size,0);assert.equal(f.closed.attachments,1);
});

test('exact official MSS placeholder never caches, origin retries, and a different tiny GIF still saves', {skip: !process.env.WEIYUE_PROVIDER_PLACEHOLDER_FIXTURE}, async () => {
  const b=fs.readFileSync(process.env.WEIYUE_PROVIDER_PLACEHOLDER_FIXTURE);
  const tiny=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
  const sameDimensions=Buffer.from(b); sameDimensions[13]^=1;
  const mss='https://upload.api.weibo.com/2/mss/msget?fid=123&source=209678993&imageType=origin';
  const packets=[b,b,b,sameDimensions,tiny]; let n=0;
  const f=fixture({fetchImage:async()=>({bytes:packets[n++],mime:'image/gif'})});
  f.state.messages[0].images=[{url:mss,originalUrl:mss}];
  f.state.messages[1].images=[{url:mss.replace('123','456')}];
  const preview=await f.request(1); assert.equal(preview.status,502); assert.equal(preview.headers.get('cache-control'),'no-store');
  await assert.rejects(()=>f.original(1),{code:'MEDIA_PLACEHOLDER'});
  await assert.rejects(()=>f.original(1),{code:'MEDIA_PLACEHOLDER'});
  assert.equal(f.imageCache.size,0); assert.equal(f.imageJobs.size,0);
  assert.deepEqual((await f.original(1)).bytes,sameDimensions);
  assert.deepEqual((await f.original(2)).bytes,tiny); assert.equal(n,5);
  assert.equal(isWeiboImagePlaceholder('https://wx1.sinaimg.cn/large/photo.gif',{bytes:b,mime:'image/gif'}),false);
});

test('large media allowance is scoped to ordinary MSS-backed native chat images', async () => {
  const seen = [];
  const f = fixture({fetchImage: async opts=>{ seen.push(opts);return image; }});
  const mss='https://upload.api.weibo.com/2/mss/msget?fid=123&source=209678993&imageType=origin';
  f.state.messages[0].images=[{url:mss}];
  await f.request(1);
  await f.request(2);
  assert.equal(seen[0].maxBytes, 48*1024*1024);
  assert.equal(seen[0].allowLargeChatImage,true);
  assert.equal(seen[1].maxBytes,undefined);
  assert.equal(seen[1].allowLargeChatImage,undefined);
});

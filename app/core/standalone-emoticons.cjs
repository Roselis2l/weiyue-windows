'use strict';

const {tokenize} = require('../renderer/linkify.js');

const MAX_STANDALONE_EMOTICONS = 16;
// Confirmed by the user in the official, normally authenticated website on
// 2026-11-24: the short link opens this standalone emoticon page, whose only
// displayed media is this animated 256 x 256 GIF. These are observed addresses,
// not a rule for constructing CDN URLs from arbitrary compic IDs. The table is
// intentionally finite; new entries need independent official-page evidence.
const CONFIRMED = Object.freeze({
  sourceUrl: 'https://t.cn/RgFE2Px',
  // The stored real sample uses HTTP. A cookie-free header-only check on
  // 2026-11-24 returned 302 to the exact confirmed HTTPS page below.
  httpSourceUrl: 'http://t.cn/RgFE2Px',
  pageUrl: 'https://photo.weibo.com/h5/comment/compic_id/1022:2305976005EGbicly1ftcu7q36u3g30740740u4?emoticon=1',
  url: 'https://wx2.sinaimg.cn/bmiddle/005EGbicly1ftcu7q36u3g30740740u4.gif',
  label: '动态表情',
  width: 256,
  height: 256,
});

// 2026-11-26: the official page rendered this same animation on repeated
// observations; currentSrc and natural dimensions were read from that page.
const CONFIRMED_THUMBS_UP = Object.freeze({
  sourceUrl: 'https://t.cn/A6HoWyT5',
  httpSourceUrl: 'http://t.cn/A6HoWyT5',
  pageUrl: 'https://photo.weibo.com/h5/comment/compic_id/1022:2305976002XJY2Tly8hpzhtfhr2jg6074074wjm02?emoticon=1',
  url: 'https://wx1.sinaimg.cn/bmiddle/002XJY2Tly8hpzhtfhr2jg6074074wjm02.gif',
  label: '动态表情',
  width: 256,
  height: 256,
});
// 2026-11-27: normally signed-in Chrome displayed a 256x256 animation on
// the exact official page. No general redirect, identifier, or CDN rule.
const CONFIRMED_GREEN_EMOTICON = Object.freeze({
  sourceUrl: 'https://t.cn/RgFEAlt',
  httpSourceUrl: 'http://t.cn/RgFEAlt',
  pageUrl: 'https://photo.weibo.com/h5/comment/compic_id/1022:2305976005EGbicly1ftcu7pkuntg30740740td?emoticon=1',
  url: 'https://wx1.sinaimg.cn/bmiddle/005EGbicly1ftcu7pkuntg30740740td.gif',
  label: CONFIRMED.label,
  width: 256,
  height: 256,
});
// 2026-12-03: the exact official page displayed this 256x256 GIF.
const CONFIRMED_DEC03_EMOTICON = Object.freeze({
  sourceUrl: 'https://t.cn/RgFEAgk',
  httpSourceUrl: 'http://t.cn/RgFEAgk',
  pageUrl: 'https://photo.weibo.com/h5/comment/compic_id/1022:2305976005EGbicly1ftcu7pz9qlg3074074ab0?emoticon=1',
  url: 'https://wx4.sinaimg.cn/bmiddle/005EGbicly1ftcu7pz9qlg3074074ab0.gif',
  label: CONFIRMED.label,
  width: 256,
  height: 256,
});
// 2026-12-06: the official page displayed this exact 256x256 GIF.
const CONFIRMED_DEC06_EMOTICON = Object.freeze({
  sourceUrl: 'https://t.cn/Ai3vEDUc',
  httpSourceUrl: 'http://t.cn/Ai3vEDUc',
  pageUrl: 'https://photo.weibo.com/h5/comment/compic_id/1022:2305976005K37oTly1g7tzqcdx01g3074074n2b?emoticon=1',
  url: 'https://wx1.sinaimg.cn/bmiddle/005K37oTly1g7tzqcdx01g3074074n2b.gif',
  label: CONFIRMED.label,
  width: 256,
  height: 256,
});
const CONFIRMED_ENTRIES = Object.freeze([CONFIRMED, CONFIRMED_THUMBS_UP, CONFIRMED_GREEN_EMOTICON, CONFIRMED_DEC03_EMOTICON, CONFIRMED_DEC06_EMOTICON]);

function resolveStandaloneEmoticonUrl(value) {
  // Match the original token, not URL.href: normalization would hide ports,
  // dot segments or other unverified spellings. No page requests or redirects
  // are performed here, and even direct GIF links retain ordinary link behavior.
  if (typeof value !== 'string') return null;
  const entry = CONFIRMED_ENTRIES.find(item => value === item.sourceUrl || value === item.httpSourceUrl || value === item.pageUrl);
  if (!entry) return null;
  return {sourceUrl: value, pageUrl: entry.pageUrl,
    url: entry.url, originalUrl: entry.url,
    label: entry.label, width: entry.width, height: entry.height};
}

function standaloneEmoticonsForMessage(message) {
  // Input must already be the current edition's visible projection. Never read
  // archived originals, share metadata or saved images, and never alter text or
  // message.images. Thus old saved messages work without a write migration and
  // these decorative GIFs do not enter the AI image/attachment collection.
  if (!message || typeof message !== 'object' || Array.isArray(message) ||
      typeof message.text !== 'string' || message.localDeletion || message.contentUnavailable ||
      (message.recall && message.recall.originalAvailable !== true)) return [];
  const result = [], seen = new Set();
  for (const part of tokenize(message.text)) {
    if (part.type !== 'link') continue;
    const descriptor = resolveStandaloneEmoticonUrl(part.text);
    if (!descriptor || seen.has(descriptor.sourceUrl)) continue;
    seen.add(descriptor.sourceUrl); result.push(descriptor);
    if (result.length >= MAX_STANDALONE_EMOTICONS) break;
  }
  return result;
}

module.exports = {resolveStandaloneEmoticonUrl, standaloneEmoticonsForMessage, MAX_STANDALONE_EMOTICONS};

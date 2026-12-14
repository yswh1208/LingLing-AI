import {pluginReaderEnabled,pluginDiscover} from './plugin-reader.js';
import { politeDelay, markRisk } from './bili-budget.js';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { loadVideoConfig } from './video-config.js';
import path from 'node:path';
import { LEISURE_DIR, ensureDir } from './paths.js';

const MEDIA_DIR = path.join(LEISURE_DIR, 'media');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';

function ensureMediaDir() { return ensureDir(MEDIA_DIR); }

export function parseVideoUrl(input) {
  const url = String(input || '').trim();
  const bv = /(BV[0-9A-Za-z]{10})/.exec(url);
  if (bv) return { platform: 'bilibili', bvid: bv[1] };
  const av = /av(\d+)/i.exec(url);
  if (av && /bilibili|b23\.tv/i.test(url)) return { platform: 'bilibili', aid: Number(av[1]) };
  if (/^https?:\/\/\S+\.(srt|vtt|txt)(\?|$)/i.test(url)) return { platform: 'subtitle-file', url };
  if (/^https?:\/\//i.test(url)) return { platform: 'unknown', url };
  return { platform: 'invalid', url };
}

async function getJson(url, headers = {}) {
  await politeDelay('video-json');
  const res = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/', ...headers }, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 120));
  try { const j = JSON.parse(text); if ([-352,-412,-401].includes(j?.code)) { markRisk(30, 'video'); throw new Error('B站风控冷却中'); } return j; } catch { throw new Error('返回不是 JSON：' + text.slice(0, 120)); }
}

function parseSrt(raw) {
  const blocks = raw.replace(/\r/g, '').split('\n\n');
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').filter(Boolean);
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;
    const idx = lines.indexOf(timeLine);
    const [a, b] = timeLine.split('-->').map((s) => s.trim());
    cues.push({ from: toSeconds(a), to: toSeconds(b), text: lines.slice(idx + 1).join(' ').trim() });
  }
  return cues;
}

function parseVtt(raw) {
  const cues = [];
  for (const block of raw.replace(/\r/g, '').split('\n\n')) {
    const lines = block.split('\n').filter(Boolean);
    const timeLine = lines.find((l) => l.includes('-->'));
    if (!timeLine) continue;
    const [a, b] = timeLine.split('-->').map((s) => s.trim().split(' ')[0]);
    cues.push({ from: toSeconds(a), to: toSeconds(b), text: lines.slice(lines.indexOf(timeLine) + 1).join(' ').replace(/<[^>]+>/g, '').trim() });
  }
  return cues;
}

export function toSeconds(hms) {
  const parts = hms.replace(',', '.').split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

export async function fetchBilibili(url) {
  const info = parseVideoUrl(url);
  if (info.platform !== 'bilibili') throw new Error('不是 B 站视频链接');
  const q = info.bvid ? 'bvid=' + info.bvid : 'aid=' + info.aid;
  const view = await getJson('https://api.bilibili.com/x/web-interface/view?' + q);
  if (view.code !== 0) throw new Error('B站接口返回错误 ' + view.code + ': ' + view.message);
  const v = view.data;
  const cid = v.pages?.[0]?.cid ?? v.cid;
  const result = {
    platform: 'bilibili', bvid: v.bvid, aid: v.aid, cid,
    title: v.title, durationSec: v.duration, owner: v.owner?.name, cover: v.pic,
    desc: (v.desc ?? '').slice(0, 200), cues: [], subtitleSource: null
  };
  try {
    const vcfg = loadVideoConfig();
    const cookie = [cachedCookie, vcfg.biliCookie].filter(Boolean).join('; ');
    const player = await wbiGet('https://api.bilibili.com/x/player/wbi/v2',{aid:v.aid,bvid:v.bvid,cid});
    if(player.code!==0)throw Error('字幕接口错误 '+player.code);
    if(player.data?.cid && String(player.data.cid)!==String(cid))throw Error('字幕不属于请求的分P');
    if(player.data?.aid && String(player.data.aid)!==String(v.aid))throw Error('字幕不属于请求的视频');
    const subs = player?.data?.subtitle?.subtitles ?? [];
    if (subs.length) {
      const available=subs.filter(s=>typeof s.subtitle_url==='string'&&s.subtitle_url.trim());
      if(!available.length)throw Error('当前视频未提供可读取的字幕地址');
      const zh = available.find((s) => /zh|ai-zh|中文/i.test(s.lan)) ?? available[0];
      const subUrl = zh.subtitle_url?.startsWith('//') ? 'https:' + zh.subtitle_url : zh.subtitle_url;
      const sub = await getJson(subUrl);
      result.cues = (sub.body ?? []).map((c) => ({ from: c.from, to: c.to, text: c.content }));
      result.subtitleSource = 'bilibili:' + zh.lan;
    }
  } catch (error) {
    result.subtitleError = String(error.message || error);
  }
  return result;
}

export async function fetchSubtitleFile(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const raw = await res.text();
  const cues = /WEBVTT/i.test(raw) ? parseVtt(raw) : parseSrt(raw);
  return { platform: 'subtitle-file', title: path.basename(new URL(url).pathname), cues, durationSec: cues.at(-1)?.to ?? 0, subtitleSource: 'file' };
}

// 只取一段：默认 600 字左右，避免一次吃进整集。
export function sliceCues(cues, startIndex = 0, maxChars = 600) {
  let text = '';
  let i = startIndex;
  for (; i < cues.length; i++) {
    const line = (cues[i].text || '').trim();
    if (!line) continue;
    text += (text ? '\n' : '') + line;
    if (text.length >= maxChars) break;
  }
  const used = cues.slice(startIndex, i + 1);
  return {
    fromIndex: startIndex,
    nextIndex: Math.min(i + 1,cues.length),
    text,
    range: used.length ? { start: fmtTime(used[0].from), end: fmtTime(used.at(-1).to), seconds: Math.round((used.at(-1).to - used[0].from)) } : null,
    chars: text.length
  };
}

export async function saveCover(coverUrl, key) {
  if (!coverUrl) return null;
  try {
    const res = await fetch(coverUrl, { headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const dir = ensureMediaDir();
    const file = path.join(dir, key + '.jpg');
    fs.writeFileSync(file, buf);
    return { path: file, bytes: buf.length, kind: 'cover' };
  } catch { return null; }
}


// ---- B 站风控（412）处理：buvid cookie + wbi 签名 ----
const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52
];

let cachedCookie = '';
let cachedKeys = null;
let keysFetchedAt = 0;

async function biliRequest(url, extraHeaders = {}) {
  await politeDelay('video-search');
  const headers = { 'user-agent': UA, referer: 'https://www.bilibili.com/', origin: 'https://www.bilibili.com', ...extraHeaders };
  const sessionCookie=loadVideoConfig().biliCookie||'';
  if(cachedCookie||sessionCookie)headers.cookie=[cachedCookie,sessionCookie].filter(Boolean).join('; ');
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + text.slice(0, 100));
  try { const j = JSON.parse(text); if ([-352,-412,-401].includes(j?.code)) { markRisk(30, 'video'); throw new Error('B站风控冷却中'); } return j; } catch { throw new Error('返回不是 JSON：' + text.slice(0, 100)); }
}

export async function refreshBuvid() {
  try {
    const data = await biliRequest('https://api.bilibili.com/x/frontend/finger/spi');
    const b3 = data?.data?.b_3;
    const b4 = data?.data?.b_4;
    if (b3) cachedCookie = 'buvid3=' + b3 + (b4 ? '; buvid4=' + b4 : '');
  } catch { /* 拿不到就继续匿名请求 */ }
  return cachedCookie;
}

export async function wbiKeys() {
  if (cachedKeys && Date.now() - keysFetchedAt < 3600_000) return cachedKeys;
  const data = await biliRequest('https://api.bilibili.com/x/web-interface/nav');
  const img = data?.data?.wbi_img?.img_url ?? '';
  const sub = data?.data?.wbi_img?.sub_url ?? '';
  const key = (u) => u.split('/').pop().split('.')[0] || '';
  const raw = key(img) + key(sub);
  if (raw.length < 64) throw new Error('拿不到 wbi 密钥');
  const mixed = MIXIN_KEY_ENC_TAB.map((i) => raw[i]).join('').slice(0, 32);
  cachedKeys = mixed;
  keysFetchedAt = Date.now();
  return mixed;
}

export function signWbi(params, mixinKey) {
  const sorted = Object.keys(params).sort().map((k) => {
    const v = String(params[k]).replace(/[!'()*]/g, '');
    return encodeURIComponent(k) + '=' + encodeURIComponent(v);
  }).join('&');
  const w = crypto.createHash('md5').update(sorted + mixinKey).digest('hex');
  return sorted + '&w_rid=' + w + '&wts=' + params.wts;
}

async function wbiGet(baseUrl, params) {
  if (!cachedCookie) await refreshBuvid();
  const mixin = await wbiKeys();
  const withTs = { ...params, wts: Math.floor(Date.now() / 1000) };
  const query = signWbi(withTs, mixin);
  return biliRequest(baseUrl + '?' + query);
}

// 用签名接口重新实现搜索：优先 wbi/search，失败回退普通 search
export async function searchBilibili(keyword, limit = 8) {
  const params = { search_type: 'video', keyword, page: 1, page_size: limit };
  let data;
  try {
    data = await wbiGet('https://api.bilibili.com/x/web-interface/wbi/search/type', params);
  } catch (error) {
    try {
      await refreshBuvid();
      data = await biliRequest('https://api.bilibili.com/x/web-interface/search/type?search_type=video&page=1&page_size='
        + limit + '&keyword=' + encodeURIComponent(keyword));
    } catch {
      throw new Error('B站搜索失败：' + String(error.message || error).slice(0, 120));
    }
  }
  if (data.code !== 0) throw new Error('B站搜索失败 ' + data.code + ': ' + data.message);
  const list = data?.data?.result ?? [];
  return list.map((v) => ({
    bvid: v.bvid,
    title: String(v.title || '').replace(/<[^>]+>/g, ''),
    author: v.author,
    duration: v.duration,
    play: v.play,
    url: 'https://www.bilibili.com/video/' + v.bvid
  })).filter((v) => v.bvid);
}




// 兴趣 → B 站分区 rid（排行榜接口不使用搜索风控）
const INTEREST_RIDS = [
  { test: /做饭|美食|料理|吃/, rid: 211, name: '美食' },
  { test: /书店|读书|文学|书|知识|冷知识|科普/, rid: 36, name: '知识' },
  { test: /设计|审美|摄影|美术|科技/, rid: 188, name: '科技·设计' },
  { test: /猫|动物|宠物|狗|日常|生活/, rid: 160, name: '生活' }
];

export function ridForInterest(text) {
  const hit = INTEREST_RIDS.find((r) => r.test.test(String(text || '')));
  return hit ? { rid: hit.rid, name: hit.name } : { rid: 160, name: '生活' };
}

export async function rankingVideos(rid, limit = 8) {
  const res = await fetch('https://api.bilibili.com/x/web-interface/ranking/v2?rid=' + rid + '&type=all', {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(20000)
  });
  const j = await res.json();
  if (j.code !== 0) throw new Error('排行榜接口错误 ' + j.code + ': ' + j.message);
  return (j?.data?.list ?? []).slice(0, limit).map((v) => ({
    bvid: v.bvid,
    title: v.title,
    author: v.owner?.name,
    duration: v.duration,
    play: v.stat?.view,
    url: 'https://www.bilibili.com/video/' + v.bvid
  }));
}

export async function discoverVideos(keyword, limit = 6) {
  if (pluginReaderEnabled()) { const r=await pluginDiscover(keyword,limit); return {...r,source:'dsh-bili-scroll'}; }
  try {
    const list = await searchBilibili(keyword, limit);
    if (list.length) return { source: 'search', videos: list };
  } catch { /* 搜索被风控，走排行 */ }
  try {
    const { rid, name } = ridForInterest(keyword);
    const list = await rankingVideos(rid, limit);
    if (list.length) return { source: 'ranking:' + name, videos: list, note: '搜索接口被风控，已改用「' + name + '」分区排行' };
  } catch { /* 排行也失败则热门 */ }
  try {
    const seeds=JSON.parse(fs.readFileSync(path.join(LEISURE_DIR,'video-seeds.json'),'utf8'));
    const matches=(seeds.videos||[]).filter(v=>Array.isArray(v.keywords)&&v.keywords.some(k=>String(keyword).includes(k))&&/^BV[0-9A-Za-z]{10}$/.test(v.bvid)).slice(0,limit).map(v=>({bvid:v.bvid,title:String(v.title).slice(0,160),url:'https://www.bilibili.com/video/'+v.bvid}));
    if(matches.length)return {source:'configured-interest-seeds',videos:matches,note:'搜索接口暂不可用，使用已核验的兴趣候选；仍须实际读取字幕才算看过'};
  } catch {}
  try {
    const res = await fetch('https://api.bilibili.com/x/web-interface/popular?ps=10&pn=1', {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(20000)
    });
    const j = await res.json();
    const list = (j?.data?.list ?? []).slice(0, limit).map((v) => ({
      bvid: v.bvid, title: v.title, author: v.owner?.name, duration: v.duration, play: v.stat?.view,
      url: 'https://www.bilibili.com/video/' + v.bvid
    }));
    return { source: 'popular', videos: list, note: '使用热门流' };
  } catch { /* nothing */ }
  return { source: 'none', videos: [], note: '当前网络下没能拿到任何视频来源' };
}

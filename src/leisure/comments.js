import {pluginReaderEnabled,pluginComments} from './plugin-reader.js';
import fs from 'node:fs';
import path from 'node:path';
import { LEISURE_DIR, readJson, ensureDir } from './paths.js';
import { loadVideoConfig, ensureBuvid, saveVideoConfig, normalizeCookie } from './video-config.js';
import { politeDelay, markRisk, status as budgetStatus } from './bili-budget.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LOG = path.join(LEISURE_DIR, 'comments.jsonl');

function headersFrom(cookie, bvid) {
  return {
    'user-agent': UA,
    referer: 'https://www.bilibili.com/video/' + bvid,
    ...(cookie ? { cookie } : {})
  };
}

async function headers(bvid) { return headersFrom(await ensureBuvid(), bvid); }

export function bvidOf(url) {
  const m = /(BV[0-9A-Za-z]{10})/.exec(String(url || ''));
  return m ? m[1] : null;
}

export async function fetchVideoMeta(bvid) {
  await politeDelay('video-meta');
  const res = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid, { headers: await headers(bvid), signal: AbortSignal.timeout(15000) });
  const j = await res.json().catch(() => ({}));
  if (j?.code !== 0 || !j?.data?.aid) throw new Error('拿不到视频信息：' + (j?.message || res.status));
  return { aid: j.data.aid, title: j.data.title, owner: j.data.owner?.name ?? '', view: j.data.stat?.view ?? 0 };
}

// 只取热门评论，默认 10 条；过滤掉纯表情/超短/纯复读
export async function fetchTopComments(bvid, { limit = 10, sort = 2 } = {}) {
  if (pluginReaderEnabled()) {
    const p = await pluginComments(bvid);
    const comments=p.flat.slice(0,Math.min(30,Math.max(1,limit))).map(c=>({id:c.id,text:c.text,like:c.like,author:''}));
    ensureDir(LEISURE_DIR);fs.appendFileSync(LOG,JSON.stringify({at:new Date().toISOString(),bvid,title:p.meta.title,count:comments.length,source:'dsh-bili-scroll',top:comments.slice(0,3).map(c=>c.text.slice(0,60))})+'\n','utf8');
    return {bvid,title:p.meta.title,owner:p.meta.owner,aid:p.meta.aid,count:comments.length,comments};
  }

  const meta = await fetchVideoMeta(bvid);
  const n = Math.max(1, Math.min(Number(limit) || 10, 20));
  await politeDelay('comments');
  const url = 'https://api.bilibili.com/x/v2/reply?type=1&oid=' + meta.aid + '&sort=' + sort + '&ps=' + n + '&pn=1';
  let res = await fetch(url, { headers: await headers(bvid), signal: AbortSignal.timeout(15000) });
  let j = await res.json().catch(() => ({}));
  if (j?.code !== 0) {
    if ([-352,-412,-401].includes(j?.code)) markRisk(30, 'comments');
    throw new Error('评论接口暂不可用：' + j?.code + '；遵守冷却，不立即重试');
  }
  const list = (j?.data?.replies || []).map((r) => ({
    id: String(r.rpid),
    text: String(r.content?.message || '').replace(/\s+/g, ' ').trim(),
    like: Number(r.like) || 0,
    author: r.member?.uname ?? ''
  })).filter((c) => c.text.length >= 6 && c.text.length <= 300);

  ensureDir(LEISURE_DIR);
  const rec = { at: new Date().toISOString(), bvid, aid: meta.aid, title: meta.title, count: list.length, top: list.slice(0, 3).map((c) => c.text.slice(0, 60)) };
  fs.appendFileSync(LOG, JSON.stringify(rec) + '\n', 'utf8');

  return { bvid, title: meta.title, owner: meta.owner, aid: meta.aid, count: list.length, comments: list };
}

// 从评论里挑"说话方式"样本：短、口语、有语气；剔除数字/机构/政策/研究等事实性断言
// 只收"语气/梗"样本：短、有语气特征、没有事实/判断
const FACTUAL = /(医院|基金|政策|救助|研究|论文|数据|统计|报道|新闻|法规|法律|条款|报销|费用|\d)/;
const ASSERTION = /(肯定|一定|其实|说明|证明|因为|所以|就是|剧本|假装|摆拍|炒作|真相|骗|据[^，。]{0,4}(说|报道)|不一样|应该是|明显|我觉得|真的假的)/;
// 明显的表达主张/祝愿/感慨，也不是"说话方式"，剔掉
const NOISE = /(觉得|希望|分享|作品|长大|支持|感谢|祝福|愿|真心|其实|大家|一起|加油|平安)/;
// 语气特征：口语语气词、网络梗、B站表情标记、感叹/疑问、emoji
const REACTION = /(捏|belike|笑|哭|可爱|绝了|离谱|真香|救命|好耶|awsl|泪|破防|绷不住|蚌埠住|麻了|乐|无语|确实|属于是|不是吧|可以的|太.{0,4}了|好.{0,4}啊|哈{2,}|！|\?|？|😭|😂|💥|\[[^\]]{1,8}\])/;

export function pickStyleSamples(comments, { max = 3 } = {}) {
  const out = [];
  for (const c of comments) {
    const t = String(c.text || '').replace(/\s+/g, '');
    if (t.length < 3 || t.length > 40) continue;
    if (FACTUAL.test(t)) continue;
    if (ASSERTION.test(t)) continue;
    if (NOISE.test(t)) continue;
    if (!REACTION.test(t)) continue;
    if (out.some((x) => x.text === t)) continue;
    out.push({ text: t, like: c.like });
    if (out.length >= max) break;
  }
  return out;
}

export function recentCommentReads(limit = 10) {
  try {
    return fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(-limit).reverse();
  } catch { return []; }
}

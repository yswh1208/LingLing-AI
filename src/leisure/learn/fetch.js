import { ensureBuvid } from '../video-config.js';
import { politeDelay, markRisk } from '../bili-budget.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

async function headers(bvid) {
  const cookie = await ensureBuvid();
  return { 'user-agent': UA, referer: 'https://www.bilibili.com/video/' + bvid, ...(cookie ? { cookie } : {}) };
}

function checkRisk(code) {
  if ([-352, -412, -401].includes(code)) { markRisk(30, 'learn'); throw new Error('B 站风控：code ' + code); }
}

export async function videoMeta(bvid) {
  await politeDelay('learn-meta');
  const r = await fetch('https://api.bilibili.com/x/web-interface/view?bvid=' + bvid, { headers: await headers(bvid), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  checkRisk(j && j.code);
  if (!j || j.code !== 0 || !j.data || !j.data.aid) throw new Error('拿不到视频信息：' + ((j && j.message) || r.status));
  return { aid: j.data.aid, title: j.data.title, owner: (j.data.owner && j.data.owner.name) || '', desc: String(j.data.desc || '').slice(0, 300) };
}

// 顶层评论：parent=0 root=0；楼中楼：带真实 parent/root
function normalize(c, depth) {
  return {
    id: String(c.rpid),
    parentId: String(c.parent || 0),
    rootId: String(c.root || 0),
    text: String((c.content && c.content.message) || '').replace(/\s+/g, ' ').trim().slice(0, 220),
    like: Number(c.like) || 0,
    author: (c.member && c.member.uname) || '',
    depth: depth,
    isReply: depth > 0
  };
}

async function fetchPage(bvid, aid, sort, ps) {
  await politeDelay('learn-comments');
  const url = 'https://api.bilibili.com/x/v2/reply?type=1&oid=' + aid + '&sort=' + sort + '&ps=' + ps + '&pn=1';
  const r = await fetch(url, { headers: await headers(bvid), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  checkRisk(j && j.code);
  if (!j || j.code !== 0) throw new Error('评论接口失败：' + ((j && j.message) || r.status));
  return j.data && j.data.replies ? j.data.replies : [];
}

// 楼中楼：拉某个根评论下的真实回复
async function fetchThread(bvid, aid, rootId, ps) {
  await politeDelay('learn-thread');
  const url = 'https://api.bilibili.com/x/v2/reply/reply?type=1&oid=' + aid + '&root=' + rootId + '&ps=' + ps + '&pn=1';
  const r = await fetch(url, { headers: await headers(bvid), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  checkRisk(j && j.code);
  if (!j || j.code !== 0) return [];
  return j.data && j.data.replies ? j.data.replies : [];
}

export async function collectComments(bvid, opts) {
  const o = opts || {};
  const hot = o.hot || 12;
  const latest = o.latest || 8;
  const threadCount = o.threads === undefined ? 3 : o.threads;
  const meta = await videoMeta(bvid);
  const hotList = await fetchPage(bvid, meta.aid, 2, hot);
  const latestList = latest > 0 ? await fetchPage(bvid, meta.aid, 0, latest) : [];

  const seen = new Set();
  const flat = [];
  for (const c of hotList.concat(latestList)) {
    const n = normalize(c, 0);
    if (!n.text || seen.has(n.id)) continue;
    seen.add(n.id);
    flat.push(n);
  }

  // 选回复最多的几个根评论，拉真实楼中楼
  const roots = hotList
    .map((c) => ({ root: String(c.rpid), rc: Number(c.rcount || (c.replies ? c.replies.length : 0)) }))
    .filter((x) => x.rc > 0)
    .sort((a, b) => b.rc - a.rc)
    .slice(0, threadCount);

  for (const rt of roots) {
    let replies = [];
    try { replies = await fetchThread(bvid, meta.aid, rt.root, 10); }
    catch (e) { if ([-352, -412, -401].some(code => String(e.message).includes(String(code)))) throw e; replies = []; }
    for (const rr of replies) {
      const n = normalize(rr, 1);
      if (!n.text || seen.has(n.id)) continue;
      n.rootId = rt.root;
      // Never invent a direct parent when the endpoint did not provide one.
      seen.add(n.id);
      flat.push(n);
    }
  }

  // 按根评论聚合成串，保持真实父子关系
  const byId = new Map(flat.map((c) => [c.id, c]));
  const threads = [];
  for (const c of flat.filter((x) => !x.isReply)) {
    const replies = flat.filter((r) => r.rootId === c.id);
    threads.push({ root: c, replies });
  }
  const multi = threads.filter((t) => t.replies.length > 0);
  multi.sort((a, b) => b.replies.length - a.replies.length);

  return {
    meta,
    flat,
    byId,
    threads: multi,
    totalComments: flat.length,
    threadCount: multi.length,
    replyCount: flat.filter((x) => x.isReply).length
  };
}

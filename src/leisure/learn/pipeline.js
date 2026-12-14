import {policy,rankVideos,ledger,recordBrowse,recordSaved} from './scroll.js';
import {addMediaRecord} from '../store.js';
import {recentInterests,pickInterest} from '../interest-history.js';
import { pluginVideo as fetchPluginVideo, pluginComments, pluginDiscover, pluginPreview } from '../plugin-reader.js';
import crypto from 'node:crypto';
import { withFileLock } from '../../file-lock.js';
import fs from 'node:fs';
import path from 'node:path';
import { collectComments } from './fetch.js';
import { understand } from './understand.js';
import { newCard, saveCard, addFailure, listCards, listFailures, beijingDate, todaySummary, pendingRetries, fullyRead, issueState, triedTodayBvids, allFailures } from './store.js';
import { fetchBilibili, sliceCues, discoverVideos } from '../video.js';
import { status as budgetStatus, detail as budgetDetail } from '../bili-budget.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', '..');

function readJson(p, fb) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } }

export function learnPools() {
  const j = readJson(path.join(ROOT, 'state', 'leisure', 'preferences.json'), null);
  if (j && Array.isArray(j.learnPools) && j.learnPools.length) return j.learnPools;
  const kws = (j && j.keywords) || ['猫', '日常'];
  return [{ name: '默认', weight: 1, keywords: kws }];
}

function pickPool() {
  const pools = learnPools();
  const total = pools.reduce((n, p) => n + (Number(p.weight) || 0), 0) || 1;
  let r = Math.random() * total;
  for (const p of pools) { r -= Number(p.weight) || 0; if (r <= 0) return p; }
  return pools[pools.length - 1];
}

export function preferences() {
  return readJson(path.join(ROOT, 'state', 'leisure', 'preferences.json'), { keywords: ['猫', '日常'] }).keywords || [];
}

// 完整处理一个视频：读内容 → 读评论 → 模型理解 → 入库
export async function processVideo(bvid, opts = {}) {
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) throw new Error('无效BV号');
  return withFileLock(path.join(ROOT, 'state/leisure/learn/process.lock'), () => processLocked(bvid, opts));
}
async function processLocked(bvid, opts) {
  // 同一个 BVID 已经有保存成功的卡片时直接复用，避免受控重跑把同一份学习成果重复写库。
  const already = listCards({ limit: 2000 }).find((c) => c.bvid === bvid && c.status === 'saved');
  if (already) return { ...already, duplicate: true };
  const metered=(opts.role||'lingling')==='lingling'&&fs.existsSync(path.join(ROOT,'state/leisure/learn/scroll.enabled'));
  if(metered){
    const d=ledger();
    if(d.watched.length>=policy.target||d.spent+d.held>=policy.limit-10000)
      return {status:'waiting',waitReason:'今日视频目标或模型预算已达',retryAt:Date.parse(d.date+'T00:00:00+08:00')+86400000};
  }
  const card = newCard({ bvid, title: '' });
  card.author=String(opts.author||'').slice(0,50);
  card.pool = opts.pool || null;
  card.keyword = opts.keyword || null;
  card.attempts = Math.max(1, Math.min(3, Number(opts.attempts) || 1));

  // 1) 读内容（字幕）
  let subtitle = '';
  try {
    const v = await fetchPluginVideo('https://www.bilibili.com/video/' + bvid);
    card.title = v.title || '';
    subtitle = (v.cues || []).map(c => String(c.text || '').trim()).filter(Boolean).join('\n');
    if (!subtitle) throw new Error(v.subtitleError || '没有可用字幕');
    if (subtitle.length > 20000) throw new Error('字幕超过完整阅读预算，换一个较短视频；未计完成');
    card.evidence = { content: { version: 2, kind: 'subtitle', complete: true, chars: subtitle.length, cueCount: v.cues.length, sha256: crypto.createHash('sha256').update(subtitle).digest('hex') } };
    if(subtitle.length>=200 && listCards({limit:500}).some(c=>fullyRead(c) && c.bvid!==bvid &&
      c.evidence.content.sha256===card.evidence.content.sha256)){
      card.status='skipped';card.failReason='字幕内容重复，跳过搬运或重投';
      addFailure({bvid,step:'read_content',reason:card.failReason,attempts:card.attempts});
      return card;
    }
    card.steps.read_content = 'done';
  } catch (e) {
    if (e && e.code === 'BILI_BUDGET') { card.status = 'waiting'; card.waitReason = '预算不足'; card.retryAt = e.retryAt; return card; }
    card.steps.read_content = 'failed';
    card.status = 'failed';
    card.failReason = '读内容失败：' + String(e.message || e).slice(0, 80);
    addFailure({ bvid, step: 'read_content', reason: card.failReason, retryAt: e.retryAt, attempts: e.code === 'BILI_BUDGET' ? Math.max(0,card.attempts-1) : card.attempts });
    card.status=issueState({reason:card.failReason,attempts:card.attempts});
    card.retryAt=e.retryAt;
    return card;
  }

  // 2) 读评论（热门 + 最新 + 楼中楼）
  let pack;
  try {
    pack = await pluginComments(bvid);
    if (!pack.totalComments) {
      // 零评论：不算完成，也不算失败，标记跳过，换下一个视频。
      // 必须落一条 failure：否则旧的重试记录会一直把同一个 BVID 捡回来（曾无限循环）。
      card.status = 'skipped';
      card.steps.read_comments = 'skipped';
      card.failReason = '该视频没有评论';
      addFailure({ bvid, step: 'read_comments', reason: card.failReason, attempts: card.attempts, retryAt: Date.now() + 86400000 });
      return card;
    }
    card.commentTotal = pack.totalComments;
    card.threadCount = pack.threadCount;
    card.replyCount = pack.replyCount;
    card.steps.read_comments = 'done';
    card.evidence.comments = pack.flat.map(c => ({ id: c.id, parentId: c.parentId, rootId: c.rootId, text: c.text }));
  } catch (e) {
    if (e && e.code === 'BILI_BUDGET') { card.status = 'waiting'; card.waitReason = '预算不足'; card.retryAt = e.retryAt; return card; }
    card.steps.read_comments = 'failed';
    card.status = 'failed';
    card.failReason = '读评论失败：' + String(e.message || e).slice(0, 80);
    addFailure({ bvid, step: 'read_comments', reason: card.failReason, retryAt: e.retryAt, attempts: e.code === 'BILI_BUDGET' ? Math.max(0,card.attempts-1) : card.attempts });
    card.status=issueState({reason:card.failReason,attempts:card.attempts});
    card.retryAt=e.retryAt;
    return card;
  }

  // 3) 模型理解
  try {
    const model=readJson(path.join(ROOT,'state/leisure/model.json'),{});
    const allowFrames=(opts.role||'lingling')==='lingling' && model.provider==='dashscope' &&
      /-vl-/i.test(model.model||'qwen3-vl-plus') && (metered?ledger().visual<policy.visual:listCards({date:beijingDate()}).filter(c=>c.evidence?.frames?.length).length<3);
    const frames=allowFrames?await pluginPreview(bvid):[];
    card.card = await understand({
      title: card.title, desc: pack.meta.desc, subtitle, pack, frames, metered, role: opts.role || 'lingling'
    });
    if(card.card.visualNote)card.evidence.frames=frames.map(({index,second,sha256})=>({index,second,sha256}));
    card.steps.understand = 'done';
  } catch (e) {
    if (e && e.code === 'BILI_BUDGET') { card.status = 'waiting'; card.waitReason = '预算不足'; card.retryAt = e.retryAt; return card; }
    card.steps.understand = 'failed';
    card.status = 'failed';
    card.failReason = '理解失败：' + String(e.message || e).slice(0, 80);
    addFailure({ bvid, step: 'understand', reason: card.failReason, retryAt: e.retryAt, attempts: e.code === 'BILI_BUDGET' ? Math.max(0,card.attempts-1) : card.attempts });
    card.status=issueState({reason:card.failReason,attempts:card.attempts});
    card.retryAt=e.retryAt;
    return card;
  }

  // 4) 入库
  card.steps.saved = 'done';
  card.status = 'saved';
  // 只记录素材类型，不再用它决定是否值得学（题材不设门槛）
  card.topic = /(省钱|好物|推荐|购买|性价比|种草|优惠)/.test(JSON.stringify(card.card || {})) ? 'life' : 'other';
  if(metered)card.date=beijingDate();
  saveCard(card);
  if(metered)recordSaved(card);
  addMediaRecord({kind:'video',source:'dsh-bili-scroll',url:'https://www.bilibili.com/video/'+bvid,bvid,title:card.title,chars:subtitle.length,evidence:{kind:'subtitle',complete:true,sha256:card.evidence.content.sha256},learningCardId:card.id});
  return card;
}

function processedBvids() {
  const set = new Set();
  for (const c of listCards({ limit: 100000 })) if (fullyRead(c)) set.add(c.bvid);
  for (const f of pendingRetries()) set.add(f.bvid);
  return set;
}

const freshAttempts = new Map(); // keyword -> 上次强制刷新时间，避免同一关键词反复刷新
const FRESH_COOLDOWN_MS = 60 * 60 * 1000;

function shortErr(e) {
  return String((e && e.message) || e).replace(/https?:\/\/\S+/g, '[url]').slice(0, 160);
}

// 搜索结果里能提前判断的两类浪费：没有评论（学了也没内容）、时长太短（几乎不会有字幕）。
// review/duration 缺失时不做判断，保持原来的行为。
function parseDuration(text) {
  const parts = String(text || '').split(':').map(Number);
  if (!parts.length || parts.some(n => !Number.isFinite(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function looksLearnable(v) {
  const review = Number(v && v.review);
  if (Number.isFinite(review) && review < 1) return false;
  const seconds = parseDuration(v && v.duration);
  if (seconds && seconds < 120) return false;
  return true;
}

export function rotateCandidates(queue,history){
  const recent=history.slice(0,4).map(c=>c.keyword).filter(Boolean);
  const last=recent[0];
  const seen=new Set();
  const sorted=queue.filter(v=>!seen.has(v.bvid)&&seen.add(v.bvid))
    .sort((a,b)=>recent.filter(k=>k===a.keyword).length-recent.filter(k=>k===b.keyword).length);
  const other=sorted.findIndex(v=>v.keyword && v.keyword!==last);
  if(other>0)sorted.unshift(...sorted.splice(other,1));
  return {sorted,avoid:last,refresh:!!last && other<0 && recent[1]===last};
}

export async function pickNextVideo(role='') {
  return withFileLock(path.join(ROOT,'state/leisure/learn/candidates.lock'),()=>pickLocked(role),{timeoutMs:120000});
}
async function pickLocked(role) {
  const done = processedBvids();
  for (const b of triedTodayBvids()) done.add(b);
  const queueFile = path.join(ROOT,'state/leisure/learn/candidates.json');
  const BV_OK = /^BV[0-9A-Za-z]{10}$/;
  const valid = (v) => v && BV_OK.test(String(v.bvid || '')) && !done.has(String(v.bvid));
  const good = (v) => valid(v) && looksLearnable(v);
  const history=role==='lingling'?listCards({limit:450}):[];
  const {sorted:queue,avoid,refresh}=rotateCandidates(readJson(queueFile,[]).filter(good),history);
  const browse=(videos,kw)=>{
    if(role!=='lingling'||!fs.existsSync(path.join(ROOT,'state/leisure/learn/scroll.enabled')))return videos;
    const ranked=rankVideos(videos,history);
    recordBrowse(ranked,kw);
    return ranked;
  };
  const chooseQueued=()=>{
    const next=queue.shift();
    fs.writeFileSync(queueFile,JSON.stringify(queue),'utf8');return next;
  };
  if(queue.length&&!refresh)return chooseQueued();
  let interests=[];
  const hour=(new Date().getUTCHours()+8)%24;
  if(role==='lingling' && hour>=9 && hour<23){
    interests=recentInterests(history);
  }
  let freshLeft = 2; // 单轮最多刷新两次，刷新也受每小时预算约束
  const attempted=new Set();
  for (let i = 0; i < (queue.length?1:6); i++) {
    const pool = pickPool();
    const kws = pool.keywords && pool.keywords.length ? pool.keywords : preferences();
    const choices=kws.filter(k=>k!==avoid&&!attempted.has(k));
    if(!choices.length&&i<5)continue;
    const kw = pickInterest(choices.length?choices:kws,interests);
    attempted.add(kw);
    let found;
    try { found = await pluginDiscover(kw, 12); }
    catch (e) { if(e.code==='BILI_BUDGET')break;console.log('[learn] 搜索失败 keyword=' + kw + '：' + shortErr(e)); continue; }
    let videos = (found && Array.isArray(found.videos)) ? found.videos : [];
    if (!videos.length) { console.log('[learn] 搜索无结果 keyword=' + kw); continue; }
    videos=browse(videos,kw);
    let pick = videos.find(good);
    // 缓存结果全都学过了：说明这个关键词的旧结果已用尽，跳过 24h 缓存刷新一次（每关键词每小时最多一次）。
    if (!pick && !queue.length && freshLeft > 0 && budgetStatus().callsLastHour < 45 && Date.now() - (freshAttempts.get(kw) || 0) > FRESH_COOLDOWN_MS) {
      freshLeft -= 1; freshAttempts.set(kw, Date.now());
      try { found = await pluginDiscover(kw, 12, { fresh: true }); }
      catch (e) { console.log('[learn] 搜索刷新失败 keyword=' + kw + '：' + shortErr(e)); continue; }
      videos = (found && Array.isArray(found.videos)) ? found.videos : [];
      videos=browse(videos,kw);
      pick = videos.find(good);
      if (!pick) console.log('[learn] 刷新后仍无新视频 keyword=' + kw);
    }
    if (!pick) continue;
    // 只把合法 BV 写回队列：曾把没有 BV 的条目写进去，导致候选池里长期躺着一条空记录。
    const rest = videos.filter(v => good(v) && v.bvid !== pick.bvid)
      .map(v => ({bvid: v.bvid, title: v.title, author:v.author, keyword: kw, pool: pool.name}));
    fs.mkdirSync(path.dirname(queueFile),{recursive:true});
    const merged=rotateCandidates([...queue,...rest].filter(v=>v.bvid!==pick.bvid),history).sorted.slice(0,24);
    fs.writeFileSync(queueFile,JSON.stringify(merged),'utf8');
    return { bvid: pick.bvid, title: pick.title, author:pick.author, keyword: kw, pool: pool.name };
  }
  return queue.length ? chooseQueued() : null;
}

// One lightweight search per interval; no paid inference for browsing.
export async function browseBatch(){
 if(!fs.existsSync(path.join(ROOT,'state/leisure/learn/scroll.enabled')))return;
 const d=ledger();
 if(d.browse.length>=policy.browse)return;
 const keys=[...new Set(learnPools().flatMap(p=>p.keywords||[]))].filter(Boolean);
 const tried=new Set(d.browse.map(v=>v.keyword));
 const kw=keys.find(k=>!tried.has(k))||pickInterest(keys,[]);
 if(!kw)return;
 const result=await pluginDiscover(kw,12);
 if(Array.isArray(result?.videos))recordBrowse(rankVideos(result.videos,listCards({limit:120})),kw);
}
export function learnStatus() {
  const sum = todaySummary();
  const cards = listCards({ date: sum.date, limit: 100 });
  return {
    summary: sum,
    scroll:fs.existsSync(path.join(ROOT,'state/leisure/learn/scroll.enabled'))?ledger():null,
    reader: 'dsh-bili-scroll 2.3.0（统一调度，插件原自动任务已关闭）',
    budget: budgetStatus(),
    budgetDetail: budgetDetail(),
    cards: cards.length,
    lastCards: cards.slice(0, 5).map((c) => ({ id: c.id, bvid: c.bvid, title: c.title, status: c.status, steps: c.steps, kind: c.card && c.card.kind, adopt: c.card && c.card.adopt })),
    failures: listFailures({ date: sum.date }).slice(0, 5),
    failuresByKind: (()=>{ const rows=listFailures({ date: sum.date }); const out={}; for(const r of rows){ const k=r.kind||'unknown'; out[k]=(out[k]||0)+1; } return out; })(),
    // 理解阶段的模型消耗单独统计，不与 B 站 HTTP 请求混算。
    modelUsage: (()=>{
      let calls = 0, tokens = 0;
      for (const c of cards) { const u = c.tokenUsage || (c.card && c.card.tokenUsage); if (u && (u.total_tokens || u.totalTokens || u.prompt_tokens)) { calls += 1; tokens += Number(u.total_tokens || u.totalTokens || 0) || 0; } }
      return { calls, tokens };
    })(),
    // 哪些视频在反复消耗请求（原始失败行，不按 bvid 合并）
    repeatVideos: (()=>{
      const rows = allFailures({ date: sum.date });
      const count = new Map(), kind = new Map();
      for (const r of rows) { const b = String(r.bvid || ''); if (!b) continue; count.set(b, (count.get(b) || 0) + 1); if (!kind.has(b)) kind.set(b, r.kind || 'unknown'); }
      return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([bvid, attempts]) => ({ bvid, attempts, kind: kind.get(bvid) }));
    })()
  };
}

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LEISURE_DIR, ensureDir } from '../paths.js';

const DIR = path.join(LEISURE_DIR, 'learn');
export const dailyTarget=()=>fs.existsSync(path.join(DIR,'scroll.enabled'))?60:20;
const CARDS = path.join(DIR, 'cards.jsonl');
const FAILS = path.join(DIR, 'failures.jsonl');
const USAGE = path.join(DIR, 'usage.jsonl');
const DAILY = path.join(DIR, 'daily.json');

export const STEPS = ['read_content', 'read_comments', 'understand', 'saved'];

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  let bad = 0;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { bad++; }
  }
  // 单行损坏（写一半/断电）只跳过坏行，不能让整个学习库永久读不出来。
  if (bad) { try { fs.appendFileSync(file + '.corrupt.log', new Date().toISOString() + ' skipped ' + bad + ' bad lines\n'); } catch {} }
  return out;
}
function append(file, obj) { ensureDir(DIR); fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8'); }
// 整文件重写必须是原子操作：先写临时文件再 rename，避免半行导致 readLines 全崩。
function writeAll(file, rows) {
  ensureDir(DIR);
  const tmp = file + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, rows.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function beijingDate(ts) {
  return new Date(ts || Date.now()).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

export function newCard(input) {
  return {
    id: 'lc_' + crypto.randomBytes(5).toString('hex'),
    date: beijingDate(),
    bvid: input.bvid,
    title: input.title || '',
    status: 'pending',
    steps: { read_content: 'pending', read_comments: 'pending', understand: 'pending', saved: 'pending' },
    commentTotal: 0,
    card: null,
    attempts: 0,
    failReason: null,
    at: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}

export function buildVariants(card) {
  const c = card.card || {};
  const xiayizhouText = String(c.xiayizhou || c.original_xiayizhou || '');
  // 每个角色只用自己那条示例：不再用 lingling 的句子兜底给 feiyu，
  // 也不能把别人的视频/读书经历变成当前角色的亲历。
  const own = (text) => ({ text: String(text || ''), enabled: Boolean(String(text || '').trim()), lastUsedAt: null });
  return {
    shared: true,
    syncedAt: new Date().toISOString(),
    lingling: own(c.lingling || c.original),
    feiyu: own(c.feiyu || c.original_feiyu),
    // 旧卡没有夏以昼改写时保留空文本，不能在检索时借大肥鱼/零零的句子冒充独立改写。
    xiayizhou: { ...own(xiayizhouText), version: 1, feedback: [], sourceId: card.bvid || null, rewritten: Boolean(xiayizhouText) }
  };
}

export function normalizeCard(row) {
  const c = row.card || {};
  const base = buildVariants(row);
  for (const persona of ['lingling', 'feiyu', 'xiayizhou']) base[persona] = { ...base[persona], ...row.variants?.[persona], text: row.variants?.[persona]?.text || base[persona].text };
  return { ...row, variants: { ...row.variants, ...base }, card: { ...c, pattern: c.technique || c.pattern || '', scene: c.fits || c.scene || '', moment: c.parentText ? '上一句：' + c.parentText + '\n这一句：' + c.replyText : c.moment || c.discussion || '' } };
}
export function fullyRead(c) { return c.evidence?.content?.complete === true && c.evidence.content.chars > 0 && c.evidence.content.version === 2; }
// 今日已失败/跳过的 BVID：候选发现与重试都要排除，避免同一个视频被反复刷。
export function triedTodayBvids(date = beijingDate()) {
  // 只排除“今天已经到终点”的视频（跳过或重试耗尽）。
  // 可重试失败仍交给 pendingRetries 处理，避免候选池被一次失败就掏空。
  const latest = new Map();
  for (const f of readLines(FAILS)) {
    if (!f.bvid) continue;
    if ((f.date || beijingDate(f.at)) !== date) continue;
    latest.set(String(f.bvid), f);
  }
  const out = new Set();
  for (const [bvid, f] of latest) {
    const state = issueState(f);
    if (state === 'skipped' || state === 'exhausted') out.add(bvid);
  }
  return out;
}

export function pendingRetries(now = Date.now()) {
  const latest = new Map();
  for (const f of readLines(FAILS)) latest.set(f.bvid, f);
  const success = new Map(readLines(CARDS).filter(c => c.status === 'saved' && fullyRead(c)).map(c => [c.bvid, Date.parse(c.updatedAt || c.at)]));
  return [...latest.values()].filter(f => (success.get(f.bvid) || 0) < Date.parse(f.at)).map(f => ({ ...f, state: issueState(f), due: (issueState(f)==='waiting' || (issueState(f)==='failed' && (f.attempts||0)<3)) && f.retryAt<=now }));
}

export function saveCard(card) {
  const withVariants = normalizeCard({ ...card, updatedAt: new Date().toISOString() });
  append(CARDS, withVariants);
  bumpDaily(withVariants);
  return withVariants;
}

function bumpDaily(card) {
  let d = {};
  try { d = JSON.parse(fs.readFileSync(DAILY, 'utf8')); } catch {}
  const day = card.date;
  d[day] = d[day] || { target: dailyTarget(), readContent: 0, readComments: 0, understood: 0, adopted: 0, expression: 0, failed: 0, videos: [] };
  const s = d[day];s.target=dailyTarget();
  if (s.videos.includes(card.bvid)) { ensureDir(DIR); fs.writeFileSync(DAILY, JSON.stringify(d, null, 2), 'utf8'); return; }
  s.videos.push(card.bvid);
  if (card.steps.read_content === 'done') s.readContent++;
  if (card.steps.read_comments === 'done') s.readComments++;
  if (card.steps.understand === 'done') s.understood++;
  if (card.steps.saved === 'done' && card.card && card.card.adopt) s.adopted++;
  if (card.steps.saved === 'done' && card.category === 'expression') s.expression++;
  if (card.status === 'failed') s.failed++;
  ensureDir(DIR);
  fs.writeFileSync(DAILY, JSON.stringify(d, null, 2), 'utf8');
}

export function issueState(entry) {
  const text=String(entry.reason||'');
  if (/没有.*字幕|字幕.*预算|字幕内容重复|没有.{0,4}评论|评论区?为空/.test(text)) return 'skipped';
  if (/预算等待|预算不足|请求已达上限|请求.*预算|冷却/.test(text)) return 'waiting';
  return (entry.attempts||0)>=3 ? 'exhausted' : 'failed';
}
// 失败分类：只做归因标签，不影响是否重试（重试规则仍由 issueState / pendingRetries 决定）。
export function classifyFailReason(reason) {
  const text = String(reason || '');
  if (/字幕内容重复/.test(text)) return 'duplicate_subtitle';
  if (/缺少真实评论来源/.test(text)) return 'missing_source';
  if (/直接回复关系不成立/.test(text)) return 'relation_invalid';
  if (/过于通用或重复|却仍标采用/.test(text)) return 'quality_rejected';
  if (/没有.*字幕/.test(text)) return 'no_subtitle';
  if (/没有.{0,4}评论|评论区?为空/.test(text)) return 'no_comments';
  if (/预算|额度/.test(text)) return 'budget';
  if (/模型调用失败|模型没有返回|不是 JSON|缺少模型 Key/.test(text)) return 'model';
  if (/fetch failed|ECONN|ETIMEDOUT|超时|timeout/i.test(text)) return 'network';
  return 'other';
}

export function addFailure(entry) {
  const backoff = [10, 30, 120];
  const n = Math.min((entry.attempts || 1) - 1, backoff.length - 1);
  const minutes = backoff[Math.max(0, n)];
  append(FAILS, { ...entry, kind: entry.kind || classifyFailReason(entry.reason), state: issueState(entry), retryAt: entry.retryAt > Date.now() ? entry.retryAt : Date.now() + minutes * 60000, at: new Date().toISOString() });
}

export function listCards({ date, limit = 50 } = {}) {
  let all = readLines(CARDS);
  if (date) all = all.filter((c) => c.date === date);
  return all.slice(-limit).reverse().map(normalizeCard);
}

// 原始失败行（不做“每个 bvid 只留最新”的合并），用于统计哪些视频反复消耗请求。
export function allFailures({ date, limit = 500 } = {}) {
  let rows = readLines(FAILS);
  if (date) rows = rows.filter((f) => (f.date || beijingDate(f.at)) === date);
  return rows.slice(-limit);
}

export function listFailures({ date } = {}) {
  const success=new Map(readLines(CARDS).filter(c=>c.status==='saved'&&fullyRead(c)).map(c=>[c.bvid,Date.parse(c.updatedAt||c.at)]));
  const latest=new Map();for(const f of readLines(FAILS))if(!date||(f.date||beijingDate(f.at))===date)latest.set(f.bvid,f);
  return [...latest.values()].filter(f=>(success.get(f.bvid)||0)<Date.parse(f.at)).map(f=>({...f,state:issueState(f)})).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)).slice(0,30);
}

export function todaySummary(date) {
  const day = date || beijingDate();
  const rows = readLines(CARDS).filter((c) => c.date === day);
  const videos = new Map();
  let rulesStored = 0;
  for (const c of rows) {
    let v = videos.get(c.bvid);
    if (!v) { v = { read: false, understood: false, adopted: false }; videos.set(c.bvid, v); }
    if (fullyRead(c) && c.steps?.read_content === 'done' && c.steps?.read_comments === 'done') v.read = true;
    if (fullyRead(c) && c.steps?.read_comments === 'done' && c.steps?.understand === 'done' && c.steps?.saved === 'done') v.understood = true;
    const ok = c.steps && c.steps.saved === 'done' && c.card && c.card.adopt;
    if (ok) { v.adopted = true; rulesStored++; }
  }
  let videosRead = 0, videosUnderstood = 0, videosAdopted = 0, failed = 0;
  for (const v of videos.values()) {
    if (v.read) videosRead++;
    if (v.understood) videosUnderstood++;
    if (v.adopted) videosAdopted++;
  }
  const issues = listFailures({ date: day });
  failed = issues.filter(f=>f.state==='failed'||f.state==='exhausted').length;
  return {
    date: day,
    target: dailyTarget(),
    videosTotal: videos.size,
    historicalUnverified: new Set(rows.filter(c => !fullyRead(c)).map(c => c.bvid)).size,
    videosRead,
    videosUnderstood,
    videosAdopted,
    rulesStored,
    failed,
    waiting: issues.filter(f=>f.state==='waiting').length,
    skipped: issues.filter(f=>f.state==='skipped').length,
    gap: Math.max(0, dailyTarget() - videosUnderstood)
  };
}

function markVariantUsed(cardIds, persona) {
  if (!cardIds || !cardIds.length || !persona) return;
  const all = readLines(CARDS);
  const set = new Set(cardIds);
  let touched = false;
  for (const c of all) {
    if (!set.has(c.id) || !c.variants || !c.variants[persona]) continue;
    c.variants[persona].lastUsedAt = new Date().toISOString();
    touched = true;
  }
  if (touched) writeAll(CARDS, all);
}

export function logUsage({ key, cardIds, scene, persona, stage = 'context_injected' }) {
  append(USAGE, { at: new Date().toISOString(), key, cardIds, persona: persona || null, stage, scene: String(scene || '').slice(0, 120) });
  markVariantUsed(cardIds, persona);
}

export function recentUsage(limit = 20) {
  return readLines(USAGE).slice(-limit).reverse();
}

// 按人检索：返回该角色自己的变体；最近用过的降权；认真倾诉时只给克制的
export function classifyScene(text) {
  const t = String(text || '');
  if (/(难过|难受|想哭|哭了|失恋|分手|撑不住|崩溃|抑郁|焦虑)/.test(t)) return 'sad';
  if (/(怎么办|开不了机|报错|求助|不会|坏了|帮帮我|求推荐)/.test(t)) return 'help';
  if (/(哈哈|笑死|绷不住|梗|离谱|整活|名场面|吐槽)/.test(t)) return 'joke';
  if (/(今天|刚|下班|路上|吃了|看到|买了|早上|晚上)/.test(t)) return 'daily';
  return 'casual';
}

export function pickVariantFor(sceneText, persona = 'lingling', opts) {
  const options = opts || {};
  const limit = options.limit === undefined ? 2 : options.limit;
  const serious = options.serious === true || ['sad', 'help'].includes(classifyScene(sceneText));
  const sceneType = options.sceneType || classifyScene(sceneText);
  const all = readLines(CARDS).map(normalizeCard).filter((c) => {
    if (!c.card || !c.card.adopt || !c.steps || c.steps.saved !== 'done' || !c.variants) return false;
    if (c.card.generic === true || c.card.repetitive === true) return false;
    if (c.card.kind === 'single' && c.card.advances !== true) return false;
    return true;
  });
  const recentIds = new Set(readLines(USAGE).filter(u => u.key === options.key && u.persona === persona && u.stage === 'context_injected').slice(-5).flatMap((u) => u.cardIds || []));
  const text = String(sceneText || '');

  // 认真倾诉时：大肥鱼完全收起网感（他底子就自带），零零最多给一条克制的
  if (serious && persona === 'feiyu') return [];
  if (sceneType === 'casual') return [];
  if (serious && sceneType !== 'sad' && sceneType !== 'help') { /* 仍是严肃语境 */ }

  const scored = all.map((c) => {
    const v = c.variants[persona]; // 只用本角色变体，不借 lingling 兜底
    if (!v || v.enabled === false) return null;
    if (persona === 'xiayizhou' && v.rewritten !== true) return null;
    if (serious && !['sad', 'help'].includes(c.card.sceneType)) return null;
    if (!v.text || String(v.text).trim().length < 2) return null;
    let score = 0;
    // 场景类型相同是最强信号
    if (c.card.sceneType && c.card.sceneType === sceneType) score += 5;
    for (const t of (c.card.tags || [])) if (t && text.includes(String(t))) score += 3;
    if (c.card.scene) {
      const key = String(c.card.scene).slice(0, 4);
      if (key && text.includes(key)) score += 2;
    }
    if (recentIds.has(c.id)) score -= 1;
    return { c, v, score };
  }).filter(Boolean);

  // 只保留真正相关的；没有相关就不注入，不拿随机卡凑数
  const relevant = scored.filter((x) => x.score > 0);
  if (!relevant.length) return [];
  relevant.sort((a, b) => (b.score - a.score) || String(b.c.at).localeCompare(String(a.c.at)));
  const cap = serious ? 1 : limit;
  return relevant.slice(0, cap).map((x) => ({ id: x.c.id, pattern: x.c.card.pattern, text: x.v.text, scene: x.c.card.scene }));
}

export function setVariantEnabled(cardId, persona, enabled) {
  const all = readLines(CARDS);
  const hit = all.find((c) => c.id === cardId);
  if (!hit || !hit.variants || !hit.variants[persona]) return null;
  hit.variants[persona].enabled = enabled !== false;
  writeAll(CARDS, all);
  return hit;
}

// 聊天检索：按场景关键词挑学习卡（只用采用的）
export function pickCardsFor(sceneText, limit = 3) {
  const cards = readLines(CARDS).filter((c) => c.card && c.card.adopt && c.steps.saved === 'done');
  if (!cards.length) return [];
  const text = String(sceneText || '');
  const scored = cards.map((c) => {
    const tags = (c.card.tags || []).join(' ');
    let score = 0;
    for (const t of (c.card.tags || [])) if (t && text.includes(String(t))) score += 3;
    if (c.card.scene && text.includes(String(c.card.scene).slice(0, 4))) score += 2;
    return { c, score };
  });
  scored.sort((a, b) => (b.score - a.score) || (String(b.c.at).localeCompare(String(a.c.at))));
  return scored.slice(0, limit).map((x) => x.c);
}

export function recordVariantFeedback(cardIds,persona,kinds){
 const all=readLines(CARDS),ids=new Set(cardIds);let changed=false;
 for(const c of all){if(!ids.has(c.id)||!c.variants?.[persona])continue;const v=c.variants[persona];v.feedback=[...(v.feedback||[]),{at:new Date().toISOString(),kinds:[...new Set(kinds)],source:'explicit_user_feedback'}].slice(-50);v.version=Number(v.version||1)+1;changed=true;}
 if(changed){const tmp=CARDS+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,all.map(JSON.stringify).join('\n')+'\n');fs.renameSync(tmp,CARDS);}
}

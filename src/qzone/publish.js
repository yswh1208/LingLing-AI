import {withFileLock} from '../file-lock.js';
import {autoSlot,similarPost,privateOrUnsafe} from './post-policy.js';
import {getEvent} from '../events/store.js';
import {resolveForSend} from '../assets/store.js';
import fs from 'node:fs';
import path from 'node:path';
import { linkEvent } from '../events/store.js';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'qzone');
const DRAFTS = path.join(DIR, 'drafts.jsonl');
const AUTH = path.join(DIR, 'astrbot.json');
const TOKEN_CACHE = path.join(DIR, 'astrbot-token.json');
const SETTINGS = path.join(DIR, 'settings.json');

export function readSettings() {
  return { enabled: true, maxPerDay: 2, ...(readJson(SETTINGS, {}) || {}) };
}
export function saveSettings(patch) {
  const next = { ...readSettings(), ...(patch || {}) };
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(next, null, 2), 'utf8');
  return next;
}
function publishedToday(drafts) {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  return drafts.filter(d=>['published','publishing','unknown'].includes(d.publishStatus)&&new Date(d.publishedAt||d.triedAt).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})===today).length;
}

function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }

export function authConfig() {
  const cfg = readJson(AUTH, null);
  if (!cfg || !cfg.baseUrl || !cfg.username) return null;
  return cfg;
}

async function login() {
  const cfg = authConfig();
  if (!cfg) throw new Error('缺少 AstrBot 连接配置（state/qzone/astrbot.json）');
  const res = await fetch(cfg.baseUrl.replace(/\/+$/, '') + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: cfg.username, password: cfg.password }),
    signal: AbortSignal.timeout(15000)
  });
  const body = await res.json().catch(() => ({}));
  const token = body?.data?.token;
  if (!res.ok || !token) throw new Error('AstrBot 登录失败：' + (body?.message || res.status));
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(TOKEN_CACHE, JSON.stringify({ token, at: Date.now() }), 'utf8');
  return token;
}

async function token({ refresh = false } = {}) {
  if (!refresh) {
    const c = readJson(TOKEN_CACHE, null);
    if (c?.token && Date.now() - c.at < 20 * 60 * 1000) return c.token;
  }
  return await login();
}

export function readDrafts() {
  try {
    return fs.readFileSync(DRAFTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch(error) {
    if(error.code==='ENOENT')return [];
    throw Error('无法完整读取说说草稿，暂停发布以避免重复');
  }
}

function rewriteDrafts(list) {
  fs.mkdirSync(DIR, { recursive: true });
  const merged=new Map(readDrafts().map(d=>[d.draftId,d]));for(const d of list)merged.set(d.draftId,d);list=[...merged.values()];
  const tmp=DRAFTS+'.tmp-'+process.pid;
  fs.writeFileSync(tmp, list.map((d) => JSON.stringify(d)).join('\n') + '\n', 'utf8');
  fs.renameSync(tmp,DRAFTS);
}

async function reconcileUncertain(draft,drafts,idx){
 const cfg=authConfig();if(!cfg)return null;
 try{
  const t=await token();const res=await fetch(cfg.baseUrl.replace(/\/+$/,'')+'/api/plug/astrbot_plugin_qzone/page/feed?scope=self&limit=10',{headers:{authorization:'Bearer '+t},signal:AbortSignal.timeout(15000)});
  if(!res.ok)return null;const body=await res.json();const at=Date.parse(draft.triedAt||'');
  const matches=(body?.data?.items||[]).filter(post=>post.can_delete===true&&String(post.content||'').trim()===String(draft.text).trim()&&Number.isFinite(at)&&Math.abs(Number(post.created_at)*1000-at)<300000);
  if(matches.length!==1)return null;const post=matches[0],tid=String(post.tid||post.id||'').split(':').pop();if(!tid)return null;
  drafts[idx]={...draft,publishStatus:'published',note:'已核实发布',lastError:null,tid,publishedAt:new Date(Number(post.created_at)*1000).toISOString(),publishedText:draft.text,reconciledAt:new Date().toISOString()};rewriteDrafts(drafts);
  if(draft.eventId)linkEvent(draft.eventId,{qzonePosts:[tid]});return {ok:true,dryRun:false,reconciled:true,tid,post};
 }catch{return null;}
}

// 发布草稿：dryRun 只校验链路，不真的发到空间
export async function publishDraft(draftId, { dryRun = true, automatic = false } = {}) {
  return withFileLock(path.join(DIR,'publish.lock'),()=>publishLocked(draftId,{dryRun,automatic}));
}
export async function verifyDraft(draftId) {
  return withFileLock(path.join(DIR,'publish.lock'),async()=>{
    const drafts=readDrafts(),idx=drafts.findIndex(d=>d.draftId===draftId),d=drafts[idx];
    if(d?.publishStatus==='published' && d.tid)return {ok:true,tid:d.tid};
    if(!['publishing','unknown'].includes(d?.publishStatus))return null;
    return (await reconcileUncertain(d,drafts,idx))||{ok:false,uncertain:true};
  });
}
async function publishLocked(draftId,{dryRun=true,automatic=false}={}) {
  const drafts = readDrafts();
  const idx = drafts.findIndex((d) => d.draftId === draftId);
  if (idx < 0) throw new Error('找不到草稿：' + draftId);
  const draft = drafts[idx];

  if(!dryRun&&drafts.some(d=>d.draftId!==draftId&&['published','publishing','unknown'].includes(d.publishStatus)&&d.eventId===draft.eventId&&d.text===draft.text&&d.imageId===draft.imageId))throw Error('相同事件和图文已有发布记录或待核实请求，已阻止重复发布');
  if(!dryRun&&['publishing','unknown'].includes(draft.publishStatus)){const verified=await reconcileUncertain(draft,drafts,idx);if(verified)return verified;throw Error('上次发布结果尚未确认，已查询自己的空间但未能唯一匹配；已阻止重复发布');}
  if (draft.status === 'blocked') throw new Error('草稿未通过一致性检查：' + (draft.problems || []).join('；'));
  if(automatic){
    const event=getEvent(draft.eventId);
    if(event?.status!=='done'||!['tool_activity','roleplay_fiction'].includes(event.sourceKind)
      ||event.date!==new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}))throw Error('只允许自动分享当天已完成的生活事件');
    if(privateOrUnsafe(draft.text)||!autoSlot(drafts)||drafts.filter(d=>['published','publishing','unknown'].includes(d.publishStatus))
       .slice(-14).some(d=>similarPost(d.text,draft.text)))throw Error('不符合公开文案、间隔或去重要求');
  }
  if (!draft.text || !String(draft.text).trim()) throw new Error('草稿文案为空');
  if (draft.publishStatus === 'published' && !dryRun) throw new Error('这条草稿已经发布过（' + draft.tid + '），避免重复发布');

  // 插件端只认 http(s) 地址，这里给一个带签名的本机直链
  const media = [];
  let imageUrl = null;
  if (draft.imageId) {
    // Re-check at publication time, including drafts created before the permission fix.
    resolveForSend(draft.imageId,{purpose:'public'});
    const cfgTmp = readJson(path.join(ROOT, 'config.json'), {});
    const secret = String(cfgTmp.consoleToken || fs.readFileSync(path.join(ROOT,'state','console-token'),'utf8').trim());
    const sig = crypto.createHash('sha256').update(draft.imageId + ':' + secret).digest('hex').slice(0, 32);
    const port = Number(cfgTmp.consolePort) || 3100;
    imageUrl = 'http://127.0.0.1:' + port + '/img/' + encodeURIComponent(draft.imageId) + '?sig=' + sig;
    media.push({ source: imageUrl });
  }

  const cfg = authConfig();
  if (!cfg) throw new Error('缺少 AstrBot 连接配置');

  const st = readSettings();
  if (!dryRun) {
    if (!st.enabled) throw new Error('说说发布已关闭（设置里可以打开）');
    const used = publishedToday(drafts);
    if (used >= Number(st.maxPerDay ?? 2)) throw new Error('今天已经发够 ' + used + ' 条了（上限 ' + st.maxPerDay + '）');
  }

  if (dryRun) {
    // 只验证：令牌能拿到、接口可达、图片能编码；不发内容
    const t = await token();
    const probe = await fetch(cfg.baseUrl.replace(/\/+$/, '') + '/api/plug/astrbot_plugin_qzone/page/status', {
      headers: { authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(15000)
    });
    const st = await probe.json().catch(() => ({}));
    return {
      ok: probe.ok,
      dryRun: true,
      wouldPost: { text: draft.text, hasImage: media.length > 0, eventId: draft.eventId },
      pluginStatus: st?.data?.login ?? null
    };
  }

  let t = await token();
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/api/plug/astrbot_plugin_qzone/page/publish';
  drafts[idx]={...draft,publishStatus:'publishing',triedAt:new Date().toISOString()};rewriteDrafts(drafts);
  let res;
  try{
  res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
    body: JSON.stringify({ content: draft.text, media }),
    signal: AbortSignal.timeout(60000)
  });
  if (res.status === 401) {
    t = await token({ refresh: true });
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + t },
      body: JSON.stringify({ content: draft.text, media }),
      signal: AbortSignal.timeout(60000)
    });
  }
  }catch(error){
    drafts[idx]={...drafts[idx],publishStatus:'unknown',lastError:'发布连接中断或超时，结果待核实'};rewriteDrafts(drafts);
    throw Error('发布结果待核实，已阻止自动重发；请查询自己的空间确认');
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.ok === false) {
    drafts[idx] = { ...draft, publishStatus: 'unknown', lastError: body?.error?.message || ('HTTP ' + res.status), triedAt: new Date().toISOString() };
    rewriteDrafts(drafts);
    throw new Error('发布失败：' + (body?.error?.message || res.status));
  }
  const post = body?.data?.post ?? null;
  const verifiedTid=post?.tid??(typeof post?.id==='string'?post.id.split(':').pop():null);
  if(!verifiedTid){drafts[idx]={...drafts[idx],publishStatus:'unknown',lastError:'接口未返回说说ID，结果待核实'};rewriteDrafts(drafts);throw Error('发布结果未确认，已阻止重复发布');}
  drafts[idx] = {
    ...draft,
    publishStatus: 'published',
    tid: verifiedTid,
    note: '发布已确认',
    publishedAt: new Date().toISOString(),
    publishedText: draft.text
  };
  rewriteDrafts(drafts);
  const tid = verifiedTid;
  if (draft.eventId && tid) {
    try { linkEvent(draft.eventId, { qzonePosts: [String(tid)] }); } catch {}
  }
  return { ok: true, dryRun: false, tid, post };
}

export async function countOwnPostsToday({minimumGapHours=0}={}) {
  const cfg=authConfig(); if(!cfg) throw new Error('缺少空间连接配置');
  const t=await token();const r=await fetch(cfg.baseUrl.replace(/\/+$/,'')+'/api/plug/astrbot_plugin_qzone/page/feed?scope=self&limit=50',{headers:{authorization:'Bearer '+t},signal:AbortSignal.timeout(15000)});
  const j=await r.json(); if(!r.ok||!Array.isArray(j?.data?.items))throw new Error('无法核实今日空间记录，暂缓自动发布');
  const today=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const own=j.data.items.filter(x=>x.can_delete===true);
  if(minimumGapHours>0 && own.some(x=>Date.now()-Number(x.created_at)*1000<minimumGapHours*3600000))return Infinity;
  return own.filter(x=>new Date(Number(x.created_at)*1000).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})===today).length;
}

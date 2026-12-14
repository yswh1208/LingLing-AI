import {pluginVideo,pluginComments} from './plugin-reader.js';
import { dailyLifeStatus } from './daily-life.js';
import fs from 'node:fs';
import path from 'node:path';
import * as leisure from './service.js';
import * as scheduler from './scheduler.js';
import * as store from './store.js';
import * as album from '../album/service.js';
import { loadAlbumConfig, saveAlbumConfig, listRecords } from '../album/store.js';
import { testConnection } from '../album/wanx.js';
import { inboxDir } from './books.js';
import { loadVideoConfig, saveVideoConfig } from './video-config.js';
import { listAssets, registerAsset } from '../assets/store.js';
import { recentEvents } from '../events/store.js';
import { shareHistory } from './share.js';
import { buildDraft, listDrafts } from '../qzone/draft.js';
import { status as biliBudgetStatus } from './bili-budget.js';
import { learnStatus, processVideo as learnProcess } from './learn/pipeline.js';
import { setVariantEnabled as setLearnVariant, listCards as learnCards, listFailures as learnFailures, recentUsage as learnUsage, todaySummary as learnSummary, pickCardsFor as learnPick } from './learn/store.js';
import { listEntries as listGlossary, updateEntry as updateGlossary, removeEntry as removeGlossary } from './glossary.js';
import { listEntries as listStyle, updateEntry as updateStyle, removeEntry as removeStyle } from './style.js';
import { publishDraft, readSettings as readQzoneSettings, saveSettings as saveQzoneSettings } from '../qzone/publish.js';
import { handleDiaryConsole } from '../diary/console-api.js';

function readJsonBody(req, maxBytes = 2_000_000) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    const timer = setTimeout(() => reject(new Error('请求体读取超时')), 30000);
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        clearTimeout(timer);
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (error) { reject(new Error('JSON 解析失败：' + error.message)); }
    });
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

function serveFile(res, file, mime) {
  try {
    const buf = fs.readFileSync(file);
    res.writeHead(200, { 'content-type': mime, 'cache-control': 'no-store' });
    res.end(buf);
    return true;
  } catch { return false; }
}

// 返回 true 表示已处理该请求。
export async function handleCompanionConsole(req, res, url, helpers) {
  const { sendJson } = helpers;
  const p = url.pathname;
  if (p.startsWith('/api/diary')) return handleDiaryConsole(req, res, url, { ...helpers, root: helpers.root });
  const isCompanion = p.startsWith('/api/leisure') || p.startsWith('/api/album') || p.startsWith('/api/events') || p.startsWith('/api/assets') || p.startsWith('/api/qzone') || p.startsWith('/api/style') || p.startsWith('/api/glossary') || p.startsWith('/api/learn');
  if (!isCompanion) return false;

  const body = req.method === 'POST' ? await readJsonBody(req) : {};

  try {
    if (req.method === 'POST' && p === '/api/leisure/plugin-probe') {
      try { const bvid=String(body.bvid||''); if(!/^BV[0-9A-Za-z]{10}$/.test(bvid))throw Error('需要有效BV号');
        const v=await pluginVideo(bvid);const comments=body.comments ? await pluginComments(bvid) : null;
        sendJson({ok:true,reader:v.source,title:v.title,cues:v.cues.length,chars:v.cues.reduce((n,c)=>n+c.text.length,0),comments:comments?.totalComments,threads:comments?.threadCount});
      } catch(e){sendJson({ok:false,error:e.message,retryAt:e.retryAt},e.code==='BILI_BUDGET'?429:502);}return true;
    }
    if (req.method === 'GET' && p === '/api/leisure/daily-life') { sendJson(dailyLifeStatus()); return true; }
    // ---------- 休闲 ----------
    if (req.method === 'GET' && p === '/api/leisure/status') { sendJson(leisure.status()); return true; }

    if (req.method === 'POST' && p === '/api/leisure/control') {
      const action = String(body.action || '');
      if (action === 'pause') { sendJson(leisure.pause(body.reason)); return true; }
      if (action === 'resume') { sendJson(leisure.resume()); return true; }
      if (action === 'on') { sendJson(leisure.setEnabled(true)); return true; }
      if (action === 'off') { sendJson(leisure.setEnabled(false)); return true; }
      sendJson({ ok: false, error: '未知操作' }, 400); return true;
    }

    if (req.method === 'POST' && p === '/api/leisure/settings') {
      const patch = {};
      if (body.interests) patch.interests = body.interests;
      if (body.quota) patch.quota = body.quota;
      if (body.paused !== undefined) patch.paused = !!body.paused;
      const next = store.saveProfile(patch);
      sendJson({ ok: true, profile: next }); return true;
    }

    if (req.method === 'GET' && p === '/api/leisure/books') { sendJson({ ok: true, books: leisure.status().shelf, inbox: inboxDir() }); return true; }

    if (req.method === 'POST' && p === '/api/leisure/import') {
      sendJson(leisure.importBook(String(body.filename || ''))); return true;
    }

    if (req.method === 'POST' && p === '/api/leisure/progress') {
      if (!body.bookId) { sendJson({ ok: false, error: '缺少 bookId' }, 400); return true; }
      sendJson(leisure.setBookProgress(body.bookId, Number(body.chapter ?? 0), Number(body.charOffset ?? 0))); return true;
    }

    if (req.method === 'GET' && p === '/api/leisure/recent') {
      const limit = Number(url.searchParams.get('limit') || 10);
      sendJson(leisure.recentActivities(limit)); return true;
    }


    // ---------- 分享 / 事件 / 素材 / 说说草稿 ----------
    if (req.method === 'GET' && p === '/api/leisure/shares') {
      sendJson({ ok: true, shares: shareHistory(Number(url.searchParams.get('limit') || 15)) });
      return true;
    }
    if (req.method === 'GET' && p === '/api/events/recent') {
      sendJson({ ok: true, events: recentEvents(Number(url.searchParams.get('limit') || 10)) });
      return true;
    }
    if (req.method === 'GET' && p === '/api/assets/list') {
      sendJson({ ok: true, assets: listAssets({ limit: Number(url.searchParams.get('limit') || 20), kind: url.searchParams.get('kind') || null }) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/assets/import') {
      try {
        const asset = registerAsset({ kind: 'user_imported', path: String(body.path || ''), description: String(body.description || '主人导入的图片') });
        sendJson({ ok: true, asset });
      } catch (e) { sendJson({ ok: false, error: String(e?.message ?? e) }, 400); }
      return true;
    }
    if (req.method === 'GET' && p === '/api/qzone/settings') {
      sendJson({ ok: true, settings: readQzoneSettings(), share: (await import('./share.js')).readShareSettings() });
      return true;
    }
    if (req.method === 'POST' && p === '/api/qzone/settings') {
      const q = saveQzoneSettings(body.qzone || {});
      const sh = (await import('./share.js')).saveShareSettings(body.share || {});
      sendJson({ ok: true, settings: q, share: sh });
      return true;
    }
    if (req.method === 'POST' && p === '/api/qzone/publish') {
      try {
        const out = await publishDraft(String(body.draftId || ''), { dryRun: body.dryRun !== false });
        sendJson(out);
      } catch (e) { sendJson({ ok: false, error: String(e?.message ?? e) }, 400); }
      return true;
    }
    if (req.method === 'GET' && p === '/api/leisure/bili-budget') {
      sendJson({ ok: true, budget: biliBudgetStatus() });
      return true;
    }
    if (req.method === 'GET' && p === '/api/learn/summary') {
      const date = url.searchParams.get('date') || undefined;
      sendJson({ ok: true, summary: learnSummary(date), status: learnStatus() });
      return true;
    }
    if (req.method === 'GET' && p === '/api/learn/cards') {
      const date = url.searchParams.get('date') || undefined;
      sendJson({ ok: true, cards: learnCards({ date, limit: Number(url.searchParams.get('limit') || 30) }) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/learn/variant') {
      const cardId = String(body.cardId || '');
      const persona = String(body.persona || '');
      if (!['lingling', 'feiyu', 'xiayizhou'].includes(persona)) { sendJson({ ok: false, error: 'persona 只能是 lingling 或 feiyu' }, 400); return true; }
      const hit = setLearnVariant(cardId, persona, body.enabled !== false);
      sendJson(hit ? { ok: true, card: { id: hit.id, variants: hit.variants } } : { ok: false, error: '找不到这张卡或这个人的变体' }, hit ? 200 : 404);
      return true;
    }
    if (req.method === 'GET' && p === '/api/learn/failures') {
      const date = url.searchParams.get('date') || undefined;
      sendJson({ ok: true, failures: learnFailures({ date }) });
      return true;
    }
    if (req.method === 'GET' && p === '/api/learn/usage') {
      sendJson({ ok: true, usage: learnUsage(Number(url.searchParams.get('limit') || 20)) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/learn/run') {
      const bvid = String(body.bvid || '').trim();
      if (!bvid) { sendJson({ ok: false, error: '需要 bvid' }, 400); return true; }
      try { sendJson({ ok: true, card: await learnProcess(bvid) }); }
      catch (e) { sendJson({ ok: false, error: String(e?.message ?? e) }, 500); }
      return true;
    }
    if (req.method === 'GET' && p === '/api/glossary/list') {
      sendJson({ ok: true, entries: listGlossary({ limit: Number(url.searchParams.get('limit') || 50) }) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/glossary/update') {
      const e = updateGlossary(String(body.id || ''), { term: body.term, meaning: body.meaning, enabled: body.enabled });
      sendJson(e ? { ok: true, entry: e } : { ok: false, error: '找不到这条' }, e ? 200 : 404);
      return true;
    }
    if (req.method === 'POST' && p === '/api/glossary/delete') {
      sendJson({ ok: removeGlossary(String(body.id || '')) });
      return true;
    }
    if (req.method === 'GET' && p === '/api/style/list') {
      sendJson({ ok: true, entries: listStyle({ limit: Number(url.searchParams.get('limit') || 50) }) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/style/update') {
      const e = updateStyle(String(body.id || ''), { text: body.text, enabled: body.enabled });
      sendJson(e ? { ok: true, entry: e } : { ok: false, error: '找不到这条' }, e ? 200 : 404);
      return true;
    }
    if (req.method === 'POST' && p === '/api/style/delete') {
      const okDelete = removeStyle(String(body.id || ''));
      sendJson({ ok: okDelete, deleted: okDelete });
      return true;
    }
    if (req.method === 'GET' && p === '/api/qzone/drafts') {
      sendJson({ ok: true, drafts: listDrafts(Number(url.searchParams.get('limit') || 10)) });
      return true;
    }
    if (req.method === 'POST' && p === '/api/qzone/draft') {
      sendJson(buildDraft({ eventId: body.eventId || null, withImage: body.withImage !== false, text: body.text || '' }));
      return true;
    }

    if (req.method === 'GET' && p === '/api/leisure/video-config') {
      const cfg = loadVideoConfig();
      sendJson({ ok: true, biliCookieConfigured: !!cfg.biliCookie, popularFallback: cfg.popularFallback });
      return true;
    }
    if (req.method === 'POST' && p === '/api/leisure/video-config') {
      const patchBody = {};
      if (typeof body.biliCookie === 'string' && body.biliCookie.trim()) patchBody.biliCookie = body.biliCookie.trim();
      if (body.biliCookie === '') patchBody.biliCookie = '';
      sendJson({ ok: true, config: saveVideoConfig(patchBody) });
      return true;
    }

    if (req.method === 'POST' && p === '/api/leisure/plan/rebuild') {
      const profile = store.loadProfile();
      const fresh = scheduler.buildDailyPlan(profile, new Date());
      store.savePlan(fresh);
      sendJson({ ok: true, plan: fresh }); return true;
    }

    // ---------- 相册 ----------
    if (req.method === 'GET' && p === '/api/album/status') { sendJson(album.status()); return true; }

    if (req.method === 'POST' && p === '/api/album/config') {
      const patch = {};
      for (const key of ['enabled', 'paused', 'region', 'model', 'size', 'referenceEnabled']) {
        if (body[key] !== undefined) patch[key] = body[key];
      }
      if (body.generationUnlimited !== undefined) {
        if (typeof body.generationUnlimited !== 'boolean') { sendJson({ok:false,error:'generationUnlimited 必须是布尔值'},400); return true; }
        patch.generationUnlimited = body.generationUnlimited;
      }
      if (typeof body.apiKey === 'string' && body.apiKey.trim()) patch.apiKey = body.apiKey.trim();
      if (body.apiKey === '') patch.apiKey = '';
      if (Array.isArray(body.autoPerDay) && body.autoPerDay.length === 2) patch.autoPerDay = body.autoPerDay.map(Number);
      const next = saveAlbumConfig(patch);
      sendJson({ ok: true, config: { ...next, apiKey: next.apiKey ? '已配置(' + next.apiKey.slice(0, 4) + '***)' : '' } });
      return true;
    }

    if (req.method === 'POST' && p === '/api/album/test') {
      sendJson(await testConnection()); return true;
    }

    if (req.method === 'GET' && p === '/api/album/list') {
      const limit = Number(url.searchParams.get('limit') || 12);
      sendJson({ ok: true, images: listRecords(limit) }); return true;
    }

    if (req.method === 'POST' && p === '/api/album/generate') {
      const result = await album.generate({ persona:helpers.persona || 'lingling', scene: body.scene, event: body.event, note: body.note, composition:body.composition, auto: false });
      sendJson(result, result.ok ? 200 : 400);
      return true;
    }

    if (req.method === 'POST' && p === '/api/album/reference') {
      sendJson(album.setReference(String(body.path || ''))); return true;
    }

    if (req.method === 'POST' && p === '/api/album/control') {
      const action = String(body.action || '');
      if (action === 'pause') { sendJson(album.pause()); return true; }
      if (action === 'resume') { sendJson(album.resume()); return true; }
      if (action === 'on') { sendJson(album.setEnabled(true)); return true; }
      if (action === 'off') { sendJson(album.setEnabled(false)); return true; }
      sendJson({ ok: false, error: '未知操作' }, 400); return true;
    }

    if (req.method === 'GET' && p.startsWith('/api/album/image/')) {
      const id = decodeURIComponent(p.slice('/api/album/image/'.length));
      const found = album.find(id);
      if (!found.ok || !found.exists) { sendJson({ ok: false, error: '图片不存在' }, 404); return true; }
      if (!serveFile(res, found.record.path, 'image/png')) { sendJson({ ok: false, error: '读取失败' }, 500); }
      return true;
    }

    sendJson({ ok: false, error: '未知接口：' + p }, 404);
    return true;
  } catch (error) {
    sendJson({ ok: false, error: String(error?.message ?? error) }, 500);
    return true;
  }
}

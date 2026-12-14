import {xiaReferencePlan,reviewXiaImage,IDENTITY_VERSION} from './xia-identity.js';
import {withFileLock} from '../file-lock.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as store from './store.js';
import * as wanx from './wanx.js';
import { todayKey } from '../leisure/store.js';
import { registerAsset } from '../assets/store.js';
import { createEvent, linkEvent, getEvent } from '../events/store.js';

const STYLE = '自然生活摄影风格，真实光线，日常场景，不过度美颜，不摆拍自拍';

// 构图约束：做饭、家务、读书这类事，人不该占满画面，更不该是自拍
const COMPOSITIONS = {
  food: '不露脸，镜头对着灶台和锅，画面里只有手、食材和锅碗，人物最多出现手臂',
  chore: '不露脸，镜头对着正在整理的书架/桌面和手，重点在物和光，不要正脸',
  reading: '不露脸或只拍侧后景，重点是摊开的书页、手和台灯，不要对着镜头',
  portrait: '人物在画面里，表情自然，不摆姿势',
  auto: ''
};

// 本地 SDXL 走 CLIP，硬上限 77 token；场景必须放最前，底稿只留一行身份标签。
const LOCAL_IDENTITY = {
  lingling: '1girl, solo, orange long hair, very long hair, amber eyes, pale skin',
  feiyu: '1girl, solo, blue hair, blue eyes, whale tail'
};
const LOCAL_COMPOSITION = {
  food: 'no face, close-up of hands and food',
  chore: 'no face, close-up of hands and objects',
  reading: 'no face, open book, hands, lamp',
  portrait: 'looking at viewer',
  auto: ''
};
const LOCAL_STYLE = 'anime illustration, masterpiece, best quality';

export function localSdxlPrompt(scene, composition = 'auto', persona = 'lingling') {
  const parts = [String(scene || '').trim()];
  const comp = LOCAL_COMPOSITION[composition];
  if (comp) parts.push(comp);
  parts.push(LOCAL_IDENTITY[persona] || LOCAL_IDENTITY.lingling, LOCAL_STYLE);
  return parts.filter(Boolean).join(', ');
}

export function pickComposition(scene = '', explicit = '') {
  const s = String(scene);
  if (COMPOSITIONS[explicit] !== undefined && explicit !== 'auto') return explicit;
  if (/正脸|看向镜头|自拍|对着镜头/.test(s)) return 'portrait';
  if (/做饭|煮|炒|烧水|切菜|洗碗|锅|面条|饺子|馄饨|馄飩|夜宵|汤/.test(s)) return 'food';
  if (/整理|擦|扫地|收拾|晾衣服|浇花/.test(s)) return 'chore';
  if (/读|翻书|看书|书页|笔记/.test(s)) return 'reading';
  return 'auto';
}

function todayCount(records) {
  const key = todayKey();
  return records.filter(r=>r.dayKey===key || (!r.dayKey && new Date(r.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})===key)).length;
}

export function status() {
  const cfg = store.loadAlbumConfig();
  const records = store.listRecords(50);
  const ref = store.referencePath();
  const limit = store.generationLimit(cfg);
  const provider = cfg.provider === 'local-sdxl' ? 'local-sdxl' : 'wanx';
  const effectiveModel = provider === 'local-sdxl' ? 'animagine-xl-4.0-ipadapter' : cfg.model;
  return {
    ok: true,
    enabled: cfg.enabled,
    paused: cfg.paused,
    provider,
    model: effectiveModel,
    configuredModel: cfg.model,
    region: cfg.region,
    size: cfg.size,
    autoPerDay: cfg.autoPerDay,
    generationUnlimited: limit === null,
    dailyGenerationLimit: limit,
    apiKeyConfigured: provider === 'wanx' ? !!cfg.apiKey : false,
    apiKeyPresent: !!cfg.apiKey,
    referenceConfigured: !!cfg.referenceImage,
    referenceExists: !!ref,
    referencePath: ref,
    todayGenerated: todayCount(records),
    todayAttempts: store.generationAttempts(todayKey()),
    todayRemaining: limit === null ? null : Math.max(0, limit - Math.max(todayCount(records), store.generationAttempts(todayKey()))),
    records: records.length
  };
}

export async function generate(options = {}) {
  return withFileLock(path.join(store.IMAGES_DIR,'..','generation.lock'),()=>generateLocked(options));
}
async function generateLocked(options = {}) {
  const cfg = store.loadAlbumConfig();
  const persona=['xiayizhou','feiyu'].includes(options.persona)?options.persona:'lingling';
  // 大肥鱼必须使用自己的形象参考；绝不回落到零零。夏以昼走原始多角度参考计划。
  if(persona==='feiyu'&&!cfg.personas?.feiyu?.referenceImage&&!options.referenceFiles?.length)return {ok:false,code:'REFERENCE_UNAVAILABLE',error:'大肥鱼形象参考未配置（personas.feiyu.referenceImage）；不会使用零零的参考图代替'};
  if(persona==='xiayizhou'){cfg.characterBrief='夏以昼，成年男性，黑棕发，紫橙色眼睛；保持参考图中的同一张脸与男性体貌，游戏角色写实三维风格。';}
  if (!cfg.enabled) return { ok: false, error: '相册功能未启用（设置 → 零零相册）' };
  if (cfg.paused && !options.force) return { ok: false, error: '自动生图已暂停' };
  const provider = cfg.provider === 'local-sdxl' ? 'local-sdxl' : 'wanx';
  if (provider === 'wanx' && !cfg.apiKey) return { ok: false, error: '未配置通义万相 API Key（设置 → 零零相册）' };
  if (provider === 'local-sdxl' && !['lingling','feiyu'].includes(persona)) return { ok: false, code: 'LOCAL_SDXL_PERSONA_UNSUPPORTED', error: '本地 SDXL 目前只接零零和大肥鱼' };

  const scene = String(options.scene || '').trim();
  if (!scene) return { ok: false, error: '缺少场景描述' };


  const composition = pickComposition(scene, options.composition || 'auto');
  const compositionLine = COMPOSITIONS[composition] || '';
  const identityPlan=persona==='xiayizhou'?xiaReferencePlan(scene):null;
  const prompt = identityPlan?[scene,compositionLine,identityPlan.prompt].filter(Boolean).join('；'):[cfg.characterBrief, scene, compositionLine, persona==='feiyu'?'保持参考图中同一位蓝发蓝眼鲸鱼尾女仆角色、二维日系插画画风，人物体型与本次所选参考图一致，不变成真人女性，不使用其他角色的脸':(cfg.visualStyle==='anime-2d'?String(cfg.stylePrompt||'二维日系插画，保持参考角色身份与正常人体比例，不生成真人照片，不输出设定表或拼贴'):STYLE)].filter(Boolean).join('；');
  // 本地 SDXL 不能用上面那串（太长会被 CLIP 截断），单独拼一份场景优先的短提示词。
  const localPrompt = provider === 'local-sdxl' ? localSdxlPrompt(scene, composition, persona) : prompt;
  // 生图工作室（本地适配）按角色给出的参考图；夏以昼仍走原始多角度参考计划，不被覆盖。
  const studioRefFiles = Array.isArray(options.referenceFiles)
    ? options.referenceFiles.map((file) => String(file)).filter((file) => file && fs.existsSync(file)).slice(0, 8)
    : (persona==='lingling'&&cfg.visualStyle==='anime-2d'?store.referencePaths():[]);
  const refFile = identityPlan?null:(studioRefFiles.length?null:(persona==='feiyu'?store.personaReferencePath('feiyu'):store.referencePath()));
  const refImg = refFile ? wanx.toDataUrl(refFile) : null;
  const refImgs=identityPlan?identityPlan.entries.map(r=>wanx.toDataUrl(r.path)):studioRefFiles.map((file)=>wanx.toDataUrl(file));

  const needsPersonReference=!['food','chore','reading'].includes(composition)&&!/不露脸|无人|空镜|只有物品|街景|风景/.test(scene);
  if(needsPersonReference&&!refImg&&!refImgs.length)return {ok:false,code:'REFERENCE_UNAVAILABLE',error:'人物图需要本角色可用的参考图；请配置参考图或改为不露脸的场景图'};
  if(options.eventId&&!getEvent(options.eventId))return {ok:false,error:'关联生活事件不存在，请先创建或选择真实事件'};
  let max;
  try { max = store.generationLimit(cfg); } catch (error) { return {ok:false,code:'INVALID_GENERATION_LIMIT',error:error.message}; }
  // All callers, including manual/model calls, share the server-side budget.
  const used=Math.max(todayCount(store.listRecords(10000)),store.generationAttempts(todayKey()));
  if(max!==null&&used>=max)return {ok:false,code:'GENERATION_QUOTA_EXCEEDED',error:'今日生图额度已用完（'+used+'/'+max+'）'};
  store.reserveGeneration(todayKey(),max);
  const referenceUsed=!!refImg||refImgs.length>0;
  // 默认仍走万相；只有 provider=local-sdxl 时才走本地 SDXL + IP-Adapter，且不把失败静默换成另一人。
  let generated=null, buf, sourceUrl=null, providerMeta=null;
  if(provider==='local-sdxl'){
    const local=await import('./local-sdxl.js');
    const localRefs=studioRefFiles.length?studioRefFiles:(refFile?[refFile]:[]);
    const localResult=await local.generateImage(localPrompt,{
      persona, scene, composition,
      referenceFiles:localRefs, size:'832*1216', mode:'txt2img', ipScale:0.6,
      seed: Math.floor(Math.random() * 2 ** 31),
    });
    if(!localResult.ok)return {ok:false,code:localResult.code||'LOCAL_SDXL_FAILED',error:localResult.error};
    buf=fs.readFileSync(localResult.path);
    providerMeta=localResult.meta;
  }else{
    generated=await wanx.generateImage(prompt,{refImg,refImgs,promptExtend:!identityPlan});
    sourceUrl=generated?.url;
    if (!sourceUrl) return { ok: false, error: '接口没有返回图片地址' };
    buf = await wanx.downloadImage(sourceUrl);
  }
  const id = store.newImageId();
  const saved = store.saveImageBuffer(id, buf);

  const record = {
    persona,
    id,
    at: new Date().toISOString(),
    dayKey: todayKey(),
    prompt: provider==='local-sdxl'?localPrompt:prompt,
    scene,
    note: options.note ?? '',
    event: options.event ?? null,
    model: provider==='local-sdxl'?'animagine-xl-4.0-ipadapter':cfg.model,
    size: providerMeta?`${providerMeta.width}*${providerMeta.height}`:cfg.size,
    referenceUsed,
    referenceIds:identityPlan?.entries.map(r=>r.id)||[],
    identityVersion:identityPlan?.version||null,
    sourceUrl,
    provider,
    providerMeta,
    requestContext: options.requestContext ? { key: String(options.requestContext.key || ''), sourceMessageId: String(options.requestContext.sourceMessageId || ''), trigger: String(options.requestContext.trigger || 'qq_request') } : null,
    providerRequestId: generated?.requestId ?? null,
    path: saved.path,
    bytes: saved.bytes,
    kind: 'ai_generated_role_life_photo'
  };
  // 登记到统一素材索引，并把 imageId 关联回事件（事件不存在则新建）
  let assetId = null;
  let eventId = options.eventId || null;
  try {
    if(persona==='xiayizhou'){
      let identityReview;
      try{identityReview=await reviewXiaImage(saved.path);}catch(e){identityReview={status:'unavailable',version:IDENTITY_VERSION,at:new Date().toISOString(),reason:String(e.message||e)};}
      record.identityReview=identityReview;
      if(identityReview.status!=='approved'){
        Object.assign(record,{composition,assetId:null,eventId:null});store.addRecord(record);
        return {ok:false,code:identityReview.status==='rejected'?'IDENTITY_REJECTED':'IDENTITY_REVIEW_UNAVAILABLE',error:identityReview.status==='rejected'?'候选图未通过夏以昼形象检查，已隔离，不自动发送或重试':'形象检查不可用，候选图已保留，不自动发送或重试',candidateId:id,identityReview};
      }
      const asset=registerAsset({kind:'role_life_photo',persona,identityReview:record.identityReview,scope:'public_role',path:saved.path,description:('夏以昼角色生成图（非现实拍摄）：'+(options.note||scene)).slice(0,150),source:{recordId:id,model:record.model}});
      Object.assign(record,{composition,assetId:asset.imageId,eventId:null});store.addRecord(record);return {ok:true,record};
    }
    if (!eventId) {
      const evt = createEvent({
        title: scene.slice(0, 60),
        location: options.location || '家里',
        status: 'planned',
        sourceKind: 'roleplay_fiction',
        summaryPublic: options.note ? String(options.note).slice(0, 120) : scene.slice(0, 120),
        detail: scene
      });
      eventId = evt.eventId;
    } else if (!getEvent(eventId)) {
      const evt = createEvent({ eventId, title: scene.slice(0, 60), status: 'planned', sourceKind: 'roleplay_fiction', summaryPublic: scene.slice(0, 120), detail: scene });
      eventId = evt.eventId;
    }
    const asset = registerAsset({
      kind: 'role_life_photo',
      persona,
      scope: getEvent(eventId)?.sourceKind==='roleplay_fiction' ? 'public_role' : 'owner_private',
      path: saved.path,
      description: (options.note || scene).slice(0, 150),
      eventId,
      source: { recordId: id, model: record.model }
    });
    assetId = asset.imageId;
    linkEvent(eventId, { images: [assetId] });
  } catch (e) {
    // 登记失败不影响已生成的图，但要留痕
    record.assetError = String(e?.message ?? e);
    if(persona==='xiayizhou'){store.addRecord(record);return {ok:false,error:'候选图登记失败，未进入可发送相册',candidateId:id};}
  }
  Object.assign(record,{composition,assetId,eventId});
  store.addRecord(record);
  return { ok: true, record: { ...record, path: saved.path, assetId, eventId, composition } };
}

export function list(limit = 10) {
  return { ok: true, images: store.listRecords(limit).map((r) => ({ id: r.id, at: r.at, scene: r.scene, path: r.path, bytes: r.bytes, referenceUsed: r.referenceUsed })) };
}

export function find(id) {
  const r = store.findRecord(id);
  if (!r) return { ok: false, error: '没有这张图的记录' };
  return { ok: true, record: r, exists: fs.existsSync(r.path) };
}

export function setReference(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) return { ok: false, error: '参考图不存在：' + abs };
  const dir = path.join(store.REFERENCE_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(abs) || '.png';
  const dest = path.join(dir, 'lingling-reference' + ext);
  fs.copyFileSync(abs, dest);
  store.saveAlbumConfig({ referenceImage: dest, referenceEnabled: true });
  return { ok: true, referenceImage: dest };
}

export function pause() { store.saveAlbumConfig({ paused: true }); return { ok: true, paused: true }; }
export function resume() { store.saveAlbumConfig({ paused: false }); return { ok: true, paused: false }; }
export function setEnabled(enabled) { store.saveAlbumConfig({ enabled: !!enabled }); return { ok: true, enabled: !!enabled }; }


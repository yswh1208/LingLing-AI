import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { recentEvents, getEvent, checkConsistency } from '../events/store.js';
import { listAssets } from '../assets/store.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'qzone');
const FILE = path.join(DIR, 'drafts.jsonl');

function ensure() { fs.mkdirSync(DIR, { recursive: true }); }

export function listDrafts(limit = 10) {
  try {
    return fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).slice(-limit).reverse();
  } catch { return []; }
}

// 从最近的"已完成"事件生成一条说说草稿：文案 + 可选配图 + 一致性检查
// 生成用的场景提示词不是"说说文案"，这类文本要拦下来
function looksLikePrompt(t) {
  return /(穿|站|坐|镜头|构图|画面|光线|背景|神情)/.test(t) && t.length > 30;
}

export function buildDraft({ eventId = null, withImage = true, text: override = '' } = {}) {
  const evt = eventId ? getEvent(eventId) : recentEvents(10).find(e=>e.status==='done');
  if (!eventId && !evt) return { ok: false, error: '没有可公开的已完成事件，先让她做点事（读书/整理/做饭）' };
  if (evt?.status !== 'done') return { ok: false, error: '找不到已完成的事件' };

  const problems = checkConsistency(evt);
  const candidates = listAssets({ eventId: evt.eventId, limit: 100 });
  const assets=candidates.filter(a=>a.scope==='public_role');
  if(withImage&&candidates.length&&!assets.length)problems.push('关联图片仅限私聊，未获公开权限；请更换公开素材或不配图');
  // 文案说做饭/家务，配图却是正脸自拍 → 图文不一致
  if (withImage && assets.length) {
    const desc = String(assets[0].description || '');
    const textForCheck = String(override || evt.summaryPublic || evt.title || '');
    const foodish = /做饭|煮|炒|锅|面条|饭|洗碗|切菜|吃/.test(textForCheck);
    const selfie = /正脸|看向镜头|半身构图|头肩/.test(desc);
    if (foodish && selfie) problems.push('图文不一致：文案写做饭，配图却是正脸人像，应换成灶台/锅/手部特写');
  }
  const image = withImage && assets.length ? assets[0] : null;

  let text = String(override || '').trim() || (evt.summaryPublic || evt.title || '').trim();
  text = text.slice(0, 120);
  if (!override && looksLikePrompt(text)) problems.push('文案像生成提示词，不像人说的话，需要重写');
  const draft = {
    draftId: 'dz_' + crypto.randomBytes(4).toString('hex'),
    eventId: evt.eventId,
    at: new Date().toISOString(),
    text,
    imageId: image ? image.imageId : null,
    imagePath: image ? image.path : null,
    problems,
    status: problems.length ? 'blocked' : 'draft',
    publishStatus: 'not_published',
    note: '草稿：未发布到 QQ 空间'
  };
  ensure();
  fs.appendFileSync(FILE, JSON.stringify(draft) + '\n', 'utf8');
  return { ok: true, draft };
}

import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ALBUM_DIR, ensureDir, readJson, writeJsonAtomic, appendJsonl, readJsonl } from '../leisure/paths.js';

const CONFIG_FILE = path.join(ALBUM_DIR, 'config.json');
const RECORD_FILE = path.join(ALBUM_DIR, 'album.jsonl');
export const IMAGES_DIR = path.join(ALBUM_DIR, 'images');
export const REFERENCE_DIR = path.join(ALBUM_DIR, 'reference');

export const DEFAULT_ALBUM_CONFIG = {
  enabled: false,
  paused: false,
  provider: 'wanx',             // wanx | local-sdxl（local-sdxl 需显式开启，默认仍走万相）
  apiKey: '',
  region: 'cn-beijing',        // cn-beijing | ap-southeast-1
  model: 'wan2.7-image',
  size: '1024*1024',
  autoPerDay: [1, 3],
  generationUnlimited: false,
  referenceImage: '',
  referenceEnabled: true,
  // 角色参考：写在配置里而不是提示词里，避免泄露到聊天上下文
  characterBrief: '成年女性，23岁，黑色齐肩发，深棕眼睛，安静偏清秀的长相，日常穿着朴素，自然生活摄影风格'
};

export function loadAlbumConfig() {
  const saved = readJson(CONFIG_FILE, null);
  if (!saved) { ensureDir(ALBUM_DIR); writeJsonAtomic(CONFIG_FILE, DEFAULT_ALBUM_CONFIG); return structuredClone(DEFAULT_ALBUM_CONFIG); }
  return { ...structuredClone(DEFAULT_ALBUM_CONFIG), ...saved };
}

export function saveAlbumConfig(patch) {
  const next = { ...loadAlbumConfig(), ...patch };
  writeJsonAtomic(CONFIG_FILE, next);
  return next;
}

export function addRecord(record) { appendJsonl(RECORD_FILE, record); }
// 历史记录缺 persona 时，用 attribution.json 里“有证据的归属”补齐，不改原记录。
function attributionMap() {
  try { return readJson(path.join(ALBUM_DIR, 'attribution.json'), {})?.records || {}; } catch { return {}; }
}
function withAttribution(row) {
  if (!row || row.persona) return row;
  const hit = attributionMap()[row.id];
  return hit?.persona ? { ...row, persona: hit.persona, personaSource: 'attribution' } : row;
}
export function listRecords(limit = 20) { const rows = readJsonl(RECORD_FILE).map(withAttribution); return rows.slice(-limit).reverse(); }
export function findRecord(id) { const row = readJsonl(RECORD_FILE).find((r) => r.id === id) ?? null; return row ? withAttribution(row) : null; }

export function newImageId() { return 'img_' + crypto.randomBytes(6).toString('hex'); }

export function saveImageBuffer(id, buf) {
  ensureDir(IMAGES_DIR);
  const file = path.join(IMAGES_DIR, id + '.png');
  fs.writeFileSync(file, buf);
  return { path: file, bytes: buf.length };
}

export function referencePath() {
  const cfg = loadAlbumConfig();
  if (!cfg.referenceImage) return null;
  const abs = path.resolve(cfg.referenceImage);
  if (!abs.startsWith(path.resolve(ALBUM_DIR)) && !abs.startsWith(path.resolve(REFERENCE_DIR))) return null;
  return fs.existsSync(abs) ? abs : null;
}

/** 当前默认形象多角度参考；仅接受相册目录内真实文件。 */
export function referencePaths() {
  const cfg=loadAlbumConfig(), base=fs.realpathSync(ALBUM_DIR);
  const files=Array.isArray(cfg.referenceImages)?cfg.referenceImages:[cfg.referenceImage];
  return [...new Set(files.filter(Boolean).map(String))].filter(file=>{
    try { const abs=fs.realpathSync(path.resolve(file));const rel=path.relative(base,abs);
      return rel!==''&&!rel.startsWith('..')&&!path.isAbsolute(rel)&&fs.statSync(abs).isFile();
    }catch{return false;}
  }).slice(0,8);
}

/** 按角色取参考图：大肥鱼绝不回落到零零；夏以昼走原始多角度参考计划，不走这里。 */
export function personaReferencePath(persona) {
  const cfg = loadAlbumConfig();
  const raw = persona === 'feiyu'
    ? cfg.personas?.feiyu?.referenceImage
    : persona === 'lingling'
      ? cfg.referenceImage
      : '';
  if (!raw) return null;
  const abs = path.resolve(String(raw));
  if (!abs.startsWith(path.resolve(ALBUM_DIR)) && !abs.startsWith(path.resolve(REFERENCE_DIR))) return null;
  return fs.existsSync(abs) ? abs : null;
}

export function generationAttempts(dayKey) { return Number(readJson(path.join(ALBUM_DIR,'generation-attempts.json'),{})[dayKey]||0); }
export function generationLimit(cfg = loadAlbumConfig()) {
  if (cfg.generationUnlimited === true) return null;
  const max = Number(cfg.autoPerDay?.[1] ?? 3);
  if (!Number.isFinite(max) || max < 0) throw Error('生图额度配置无效');
  return Math.floor(max);
}
export function reserveGeneration(dayKey, max) {
  const file = path.join(ALBUM_DIR, 'generation-attempts.json'), data = readJson(file, {});
  const used = generationAttempts(dayKey);
  if (max !== null && (!Number.isFinite(max) || max < 0)) throw Error('生图额度配置无效');
  if (max !== null && used >= max) throw Error('今日生图尝试已达到上限（' + used + '/' + max + '），请在相册设置中调整');
  data[dayKey] = used + 1;
  const days = Object.keys(data).sort();
  for (const d of days.slice(0, -14)) delete data[d];
  writeJsonAtomic(file, data);
}

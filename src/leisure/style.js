import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LEISURE_DIR, ensureDir } from './paths.js';

// 语料库：只存"说话方式"的短样本，主人可以看、改、删、停用
const FILE = path.join(LEISURE_DIR, 'style-library.json');

export function readLibrary() {
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return Array.isArray(j.entries) ? j : { entries: [] };
  } catch { return { entries: [] }; }
}

function write(data) {
  ensureDir(LEISURE_DIR);
  const tmp = FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

const norm = (t) => String(t || '').replace(/\s+/g, '').trim();

export function listEntries({ limit = 100, activeOnly = false } = {}) {
  const all = readLibrary().entries;
  return (activeOnly ? all.filter((e) => e.enabled !== false) : all).slice(-limit).reverse();
}

// 从评论取样入库：同一句不重复，最多保留 200 条
export function addSamples(samples, { bvid = null, title = '' } = {}) {
  const data = readLibrary();
  const added = [];
  for (const s of samples || []) {
    const text = norm(s.text).slice(0, 60);
    if (!text) continue;
    if (data.entries.some((e) => norm(e.text) === text)) continue;
    const entry = {
      id: 'st_' + crypto.randomBytes(3).toString('hex'),
      text,
      enabled: true,
      source: bvid ? { bvid, title } : null,
      learnedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    data.entries.push(entry);
    added.push(entry);
  }
  if (data.entries.length > 200) data.entries = data.entries.slice(-200);
  if (added.length) write(data);
  return added;
}

export function updateEntry(id, patch = {}) {
  const data = readLibrary();
  const e = data.entries.find((x) => x.id === id);
  if (!e) return null;
  if (patch.text !== undefined) e.text = norm(patch.text).slice(0, 60);
  if (patch.enabled !== undefined) e.enabled = patch.enabled !== false;
  e.updatedAt = new Date().toISOString();
  write(data);
  return e;
}

export function removeEntry(id) {
  const data = readLibrary();
  const before = data.entries.length;
  data.entries = data.entries.filter((x) => x.id !== id);
  if (data.entries.length === before) return false;
  write(data);
  return true;
}

// 注入聊天上下文用的少量样本（只启用的，取最近 5 条）
export function contextSamples(limit = 5) {
  return listEntries({ limit: 200, activeOnly: true })
    .slice(0, limit)
    .map((e) => e.text);
}

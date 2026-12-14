import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LEISURE_DIR, ensureDir } from './paths.js';

// 用语库：每一条都必须带"人能看懂的解释"，否则不收
const FILE = path.join(LEISURE_DIR, 'glossary.json');

function read() { try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(j.entries) ? j : { entries: [] }; } catch { return { entries: [] }; } }
function write(d) { ensureDir(LEISURE_DIR); const t = FILE + '.tmp-' + process.pid; fs.writeFileSync(t, JSON.stringify(d, null, 2), 'utf8'); fs.renameSync(t, FILE); }

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// 只收"短语级别"的词：太长的是句子，太短没意义
export function isReasonableTerm(term) {
  const t = norm(term);
  if (t.length < 2 || t.length > 12) return { ok: false, why: '用语长度应在 2~12 字之间' };
  if (/^[A-Za-z0-9\s]+$/.test(t) && t.length > 8) return { ok: false, why: '纯字母缩写太长，主人大概率看不懂' };
  return { ok: true };
}

// 解释必须是人话：够短、够白话、不能是"就是那个意思"
export function isUnderstandable(meaning) {
  const m = norm(meaning);
  if (m.length < 4) return { ok: false, why: '解释太短，至少要一句人话' };
  if (m.length > 60) return { ok: false, why: '解释太长，压缩到 60 字以内' };
  if (/^(就是|那个|这个|懂的都懂|不言自明)/.test(m)) return { ok: false, why: '解释等于没说' };
  const cjk = (m.match(/[\u4e00-\u9fa5]/g) || []).length;
  if (cjk < 4) return { ok: false, why: '解释里至少要有几个汉字，主人要能读懂' };
  return { ok: true };
}

export function addEntry({ term, meaning, example = '', source = null }) {
  const t = norm(term);
  const m = norm(meaning);
  const tOk = isReasonableTerm(t);
  if (!tOk.ok) throw new Error(tOk.why);
  const mOk = isUnderstandable(m);
  if (!mOk.ok) throw new Error(mOk.why);

  const data = read();
  const exist = data.entries.find((e) => e.term === t);
  if (exist) {
    exist.meaning = m;
    exist.example = norm(example).slice(0, 60) || exist.example;
    exist.updatedAt = new Date().toISOString();
    write(data);
    return exist;
  }
  const entry = {
    id: 'gl_' + crypto.randomBytes(3).toString('hex'),
    term: t,
    meaning: m,
    example: norm(example).slice(0, 60),
    enabled: true,
    source,
    learnedAt: new Date().toISOString()
  };
  data.entries.push(entry);
  if (data.entries.length > 200) data.entries = data.entries.slice(-200);
  write(data);
  return entry;
}

export function listEntries({ limit = 100, activeOnly = false } = {}) {
  const all = read().entries;
  return (activeOnly ? all.filter((e) => e.enabled !== false) : all).slice(-limit).reverse();
}

export function updateEntry(id, patch = {}) {
  const data = read();
  const e = data.entries.find((x) => x.id === id);
  if (!e) return null;
  if (patch.term !== undefined) e.term = norm(patch.term).slice(0, 12);
  if (patch.meaning !== undefined) e.meaning = norm(patch.meaning).slice(0, 60);
  if (patch.enabled !== undefined) e.enabled = patch.enabled !== false;
  e.updatedAt = new Date().toISOString();
  write(data);
  return e;
}

export function removeEntry(id) {
  const data = read();
  const n = data.entries.length;
  data.entries = data.entries.filter((x) => x.id !== id);
  if (data.entries.length === n) return false;
  write(data);
  return true;
}

// 注入聊天上下文：只取最近 5 条，格式"词 = 意思"，让她用得对
export function contextEntries(limit = 5) {
  return listEntries({ limit: 300, activeOnly: true }).slice(0, limit).map((e) => e.term + ' = ' + e.meaning);
}

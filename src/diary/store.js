import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// 日记存储刻意复用现有 state 目录与 JSON/JSONL 风格，不引入第二套数据库。
// 原始聊天仍然是 state/conversation-archive 下的 SQLite 档案；这里只保存
// “整理后的索引 + 证据引用 + 处理进度”，删除/纠正后由索引层同步失效。

export const DIARY_KINDS = Object.freeze({ DIARY: 'diary', CHANGE: 'change', TODO: 'todo' });
export const TODO_STATUS = Object.freeze({ PENDING: 'pending', IN_PROGRESS: 'in_progress', DONE: 'done', CANCELLED: 'cancelled' });
export const CHANGE_CATEGORIES = Object.freeze(['preference', 'address', 'agreement', 'relationship', 'config', 'task', 'other']);

const DAY_MS = 24 * 60 * 60 * 1000;

export function parsePrivateKey(key) {
  const m = /^private:([1-9]\d{0,11})(?:#([a-z0-9_-]{1,32}))?$/.exec(String(key ?? '').trim());
  if (!m) throw new Error('日记只接受真实好友私聊 key（private:<QQ号>[#persona]）');
  return { key: 'private:' + m[1] + (m[2] ? '#' + m[2] : ''), qq: m[1], persona: m[2] || '' };
}

export function accountLabel(key, ownerQQ) {
  const { qq, persona } = parsePrivateKey(key);
  if (String(qq) === String(ownerQQ)) return '零零（管理员）';
  if (persona === 'xiayizhou') return '联系人甲 / 夏以昼';
  return '大肥鱼 / 好友 ' + qq;
}

export function shanghaiDate(value = Date.now()) {
  const d = value instanceof Date ? value : new Date(Number(value));
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(d);
}

export function shanghaiClock(value = Date.now()) {
  const d = value instanceof Date ? value : new Date(Number(value));
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).format(d);
}

export function dayBounds(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey));
  if (!m) throw new Error('日期必须是 YYYY-MM-DD');
  const start = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00+08:00`);
  if (!Number.isFinite(start)) throw new Error('日期无效');
  return { start, end: start + DAY_MS };
}

export function recentDateKeys(days, now = Date.now()) {
  const out = [];
  const base = dayBounds(shanghaiDate(now)).start;
  for (let i = 0; i < Math.max(1, Number(days) || 3); i += 1) out.push(shanghaiDate(base - i * DAY_MS + 12 * 60 * 60 * 1000));
  return out;
}

export function normalizeText(value) {
  return String(value ?? '')
    .replace(/[\s\u3000]+/g, ' ')
    .replace(/[，。！？、,.!?;；:："'“”‘’（）()【】\[\]…—-]+/g, '')
    .trim()
    .toLowerCase();
}

export function fingerprint(value) {
  const n = normalizeText(value);
  return n ? crypto.createHash('sha256').update(n.slice(0, 500)).digest('hex').slice(0, 24) : '';
}

export function evidenceRef(ref) {
  if (!ref || typeof ref !== 'object') return null;
  const kind = String(ref.kind || (ref.tool ? 'tool_result' : 'message'));
  const id = String(ref.messageId ?? ref.id ?? ref.callId ?? '').slice(0, 300);
  if (!id && !ref.tool) return null;
  return {
    kind,
    id,
    messageId: ref.messageId ? String(ref.messageId).slice(0, 300) : undefined,
    time: Number(ref.time) || 0,
    direction: ref.direction ? String(ref.direction).slice(0, 20) : undefined,
    quote: String(ref.quote ?? '').slice(0, 500),
    tool: ref.tool ? String(ref.tool).slice(0, 160) : undefined,
    sessionId: ref.sessionId ? String(ref.sessionId).slice(0, 160) : undefined,
    result: ref.result ? String(ref.result).slice(0, 500) : undefined
  };
}

export function mergeEvidence(a = [], b = []) {
  const seen = new Set();
  const out = [];
  for (const ref of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
    const e = evidenceRef(ref);
    if (!e) continue;
    const k = [e.kind, e.id, e.tool || '', e.time || ''].join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
  }
  return out.slice(-32);
}

export function normalizeItem(item) {
  if (typeof item === 'string') return { text: item.trim().slice(0, 1000), evidence: [] };
  if (!item || typeof item !== 'object') return null;
  const text = String(item.text ?? item.content ?? item.value ?? '').trim().slice(0, 1000);
  if (!text) return null;
  const evidence = Array.isArray(item.evidence) ? item.evidence.map(evidenceRef).filter(Boolean) : [];
  return { text, evidence: mergeEvidence(evidence) };
}

export function normalizeItems(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const item = normalizeItem(raw);
    if (!item) continue;
    const k = normalizeText(item.text);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out.slice(0, 80);
}

function defaultMeta(account) {
  return {
    account,
    cursorTime: 0,
    toolCursorTime: 0,
    processedIds: [],
    suppressedMessageIds: [],
    suppressedTexts: [],
    suppressedDates: [],
    lastCheckedAt: 0,
    lastAttemptAt: 0,
    lastSuccessAt: 0,
    lastSummarizedAt: 0,
    lastError: '',
    lastErrorAt: 0,
    failCount: 0,
    lastBatch: null,
    // 管理员纠正某条变化后，锁定“产生旧值的那批证据”，防止同一批旧摘要把旧值写回来；
    // 新消息带来新证据时仍可正常更新。
    changeLocks: [],
    updatedAt: 0
  };
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readJsonl(file) {
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 跳过损坏行，不阻塞其余记录 */ }
  }
  return out;
}

export class DiaryStore {
  constructor(root, { ownerQQ } = {}) {
    this.root = path.resolve(root);
    this.ownerQQ = String(ownerQQ ?? '');
    this.base = path.join(this.root, 'state', 'diary');
    this.cache = new Map();
  }

  accountDir(key) {
    const { key: account, qq, persona } = parsePrivateKey(key);
    const dir = path.join(this.base, 'private-' + qq + (persona ? '--' + persona : ''));
    const rel = path.relative(this.base, dir);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('日记目录越界');
    return { account, dir };
  }

  ensure(key) {
    const { account, dir } = this.accountDir(key);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('拒绝使用日记目录链接');
    return { account, dir };
  }

  metaFile(key) { return path.join(this.accountDir(key).dir, 'meta.json'); }
  entriesFile(key) { return path.join(this.accountDir(key).dir, 'entries.jsonl'); }
  toolFile(key) { return path.join(this.accountDir(key).dir, 'tool-events.jsonl'); }

  loadMeta(key) {
    const { account } = this.accountDir(key);
    const saved = readJson(this.metaFile(key), null);
    const meta = { ...defaultMeta(account), ...(saved && typeof saved === 'object' ? saved : {}) };
    meta.account = account;
    for (const field of ['cursorTime', 'toolCursorTime', 'lastCheckedAt', 'lastAttemptAt', 'lastSuccessAt', 'lastSummarizedAt', 'lastErrorAt', 'failCount', 'updatedAt']) {
      meta[field] = Number(meta[field]) || 0;
    }
    for (const field of ['processedIds', 'suppressedMessageIds', 'suppressedTexts', 'suppressedDates']) {
      if (!Array.isArray(meta[field])) meta[field] = [];
    }
    if (!Array.isArray(meta.changeLocks)) meta.changeLocks = [];
    return meta;
  }

  saveMeta(key, meta) {
    const { account } = this.ensure(key);
    const next = { ...meta, account, updatedAt: Date.now() };
    next.processedIds = [...new Set(next.processedIds.map(String))].slice(-4000);
    next.suppressedMessageIds = [...new Set(next.suppressedMessageIds.map(String))].slice(-5000);
    next.suppressedTexts = [...new Set(next.suppressedTexts.map(String))].slice(-3000);
    next.suppressedDates = [...new Set(next.suppressedDates.map(String))].slice(-1000);
    next.changeLocks = (Array.isArray(next.changeLocks) ? next.changeLocks : []).filter((x) => x && x.key).slice(-500);
    atomicWriteJson(this.metaFile(key), next);
    return next;
  }

  appendRecord(key, record) {
    const { account } = this.ensure(key);
    const row = { _op: 'put', account, ...record };
    fs.appendFileSync(this.entriesFile(key), JSON.stringify(row) + '\n', { encoding: 'utf8', mode: 0o600 });
    this.cache.delete(account);
    return row;
  }

  patchRecord(key, id, set) {
    const { account } = this.ensure(key);
    const row = { _op: 'patch', id: String(id), account, set: set && typeof set === 'object' ? set : {}, at: Date.now() };
    fs.appendFileSync(this.entriesFile(key), JSON.stringify(row) + '\n', { encoding: 'utf8', mode: 0o600 });
    this.cache.delete(account);
    return row;
  }

  appendToolEvent(key, event) {
    const { account } = this.ensure(key);
    fs.appendFileSync(this.toolFile(key), JSON.stringify({ account, ...event }) + '\n', { encoding: 'utf8', mode: 0o600 });
    return event;
  }

  toolEvents(key, { after = 0, until = Date.now(), limit = 80 } = {}) {
    const rows = readJsonl(this.toolFile(key));
    return rows
      .filter((e) => e && Number(e.time) > Number(after) && Number(e.time) <= Number(until))
      .sort((a, b) => Number(a.time) - Number(b.time))
      .slice(-Math.max(1, Number(limit) || 80));
  }

  // 读取并回放追加日志。patch 只改指定字段，旧版本永远不会被覆盖，
  // 这样“被替代的旧版本”仍然可追溯，但索引只把当前版本当现状。
  loadState(key) {
    const { account, dir } = this.accountDir(key);
    const file = this.entriesFile(key);
    let stamp = 'missing';
    try {
      const st = fs.statSync(file);
      stamp = st.mtimeMs + ':' + st.size;
    } catch { /* 没有记录 */ }
    const cached = this.cache.get(account);
    if (cached && cached.stamp === stamp) return cached.state;

    const map = new Map();
    for (const row of readJsonl(file)) {
      if (!row || typeof row !== 'object') continue;
      if (row._op === 'patch') {
        const current = map.get(String(row.id));
        if (!current) continue;
        const set = row.set && typeof row.set === 'object' ? row.set : {};
        map.set(String(row.id), { ...current, ...set, updatedAt: Number(set.updatedAt) || Number(row.at) || current.updatedAt });
      } else {
        const id = String(row.id || '');
        if (!id) continue;
        map.set(id, { ...row, id, account, updatedAt: Number(row.updatedAt) || Number(row.createdAt) || Date.now() });
      }
    }

    const all = [...map.values()];
    const active = all.filter((e) => e.status !== 'deleted');
    const diaryByDate = new Map();
    for (const e of active.filter((x) => x.kind === DIARY_KINDS.DIARY && x.date)) {
      const old = diaryByDate.get(e.date);
      if (!old || Number(e.updatedAt) >= Number(old.updatedAt)) diaryByDate.set(e.date, e);
    }
    const canonicalChangeKey = (value) => String(value ?? '')
      .replace(/^\s*记忆\s*[:：]\s*/, '')
      .replace(/[\s。！？!?，,；;：:、]+$/g, '')
      .trim();
    const changes = active
      .filter((e) => e.kind === DIARY_KINDS.CHANGE && e.key && !e.supersededBy)
      .map((e) => ({ ...e, key: canonicalChangeKey(e.key) }))
      .filter((e) => e.key)
      .sort((a, b) => (Number(a.effectiveAtMs) || Date.parse(a.effectiveAt) || Number(a.createdAt) || 0) - (Number(b.effectiveAtMs) || Date.parse(b.effectiveAt) || Number(b.createdAt) || 0));
    const currentChanges = new Map();
    for (const c of changes) {
      const k = String(c.category || 'other') + '|' + String(c.key);
      const prev = currentChanges.get(k);
      if (!prev || (Number(c.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) currentChanges.set(k, c);
    }
    const todos = active
      .filter((e) => e.kind === DIARY_KINDS.TODO)
      .sort((a, b) => Number(a.createdAt || 0) - Number(b.createdAt || 0));
    const openTodos = todos.filter((t) => [TODO_STATUS.PENDING, TODO_STATUS.IN_PROGRESS].includes(t.todoStatus));

    const state = {
      account, dir, all, active, diaryByDate,
      changes, allChanges: active.filter((e) => e.kind === DIARY_KINDS.CHANGE && e.key).map((e) => ({ ...e, key: canonicalChangeKey(e.key) })).filter((e) => e.key),
      currentChanges: [...currentChanges.values()],
      todos, openTodos,
      history: all.filter((e) => e.supersededBy || e.status === 'deleted')
    };
    this.cache.set(account, { stamp, state });
    return state;
  }

  listAccounts() {
    const keys = new Set();
    for (const base of [this.base, path.join(this.root, 'state', 'conversation-archive')]) {
      let rows = [];
      try { rows = fs.readdirSync(base, { withFileTypes: true }); } catch { /* 目录尚未创建 */ }
      for (const row of rows) {
        if (!row.isDirectory()) continue;
        const m = /^private-([1-9]\d{0,11})(?:--([a-z0-9_-]{1,32}))?$/.exec(row.name);
        if (m) keys.add('private:' + m[1] + (m[2] ? '#' + m[2] : ''));
      }
    }
    if (this.ownerQQ) keys.add('private:' + this.ownerQQ);
    return [...keys].sort((a, b) => {
      if (a === 'private:' + this.ownerQQ) return -1;
      if (b === 'private:' + this.ownerQQ) return 1;
      return a.localeCompare(b);
    });
  }

  pendingMessageCount(key, archive, limit = 500) {
    const meta = this.loadMeta(key);
    if (!archive || typeof archive.list !== 'function') return 0;
    try {
      const rows = archive.list(key, { after: Math.max(0, meta.cursorTime - 1), until: Date.now(), limit });
      const processed = new Set(meta.processedIds);
      const suppressed = new Set(meta.suppressedMessageIds);
      return rows.filter((m) => !processed.has(String(m.id)) && !suppressed.has(String(m.id))).length;
    } catch { return 0; }
  }
}

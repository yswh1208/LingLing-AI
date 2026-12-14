// 聊天归档后台写入器（不依赖模型主动调用工具）。
//
// 目录约定（桌面随手记录，管理员已授权，20GB 全目录共享额度）：
//   随手记录/<角色名>/聊天归档/<YYYY-MM-DD>/<private|group>-<会话标识>-<哈希>.md
//   随手记录/<角色名>/学习笔记/    （模型自主写的提炼笔记走 qq_notebook，另建目录）
//   随手记录/<角色名>/随手记/      （同上）
//
// 可靠性：
//   1) enqueue 同步追加到 .outbox.jsonl（先落盘再异步），进程崩溃不丢待归档事件；
//   2) drain 在既有跨进程锁内执行（与 qq_notebook 共用同一个锁文件），
//      成功写入后才把 outbox 里对应行移除（游标推进=文件确实落盘）；
//   3) 按 <kind>:<消息ID> 在目标文件里查标记去重，断线重连/重试不会重复记录；
//   4) 失败保留待办，指数退避重试，不高速循环；
//   5) 容量按“整个随手记录文件夹”统计（含其他角色与既有文件），到上限停止新增且不删旧文件。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withFileLock } from '../file-lock.js';

export const JOURNAL_LIMIT = 20_000_000_000;
export const ROLE_NAMES = { lingling: '零零', feiyu: '大肥鱼', xiayizhou: '夏以昼' };
const SUB = { archive: '聊天归档', learn: '学习笔记', note: '随手记' };
const MAX_EVENTS_PER_DRAIN = 400;
const MAX_BACKOFF_MS = 300_000;

function pad(n) { return String(n).padStart(2, '0'); }
function localStamp(t) {
  const d = new Date(Number(t) || Date.now());
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}
function dayOf(t) {
  const d = new Date(Number(t) || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function safeConversation(key) {
  const raw = String(key || '');
  const kind = raw.startsWith('group:') ? 'group' : 'private';
  const body = raw.replace(/^[a-z]+:/, '').replace(/[^A-Za-z0-9_#-]/g, '_').slice(0, 40) || 'unknown';
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 6);
  return { kind, name: `${kind}-${body}-${hash}` };
}
function oneLine(text, max = 2000) {
  const s = String(text ?? '').replace(/\r?\n/g, ' ⏎ ').replace(/\s{2,}/g, ' ').trim();
  return s.length > max ? s.slice(0, max) + '…' : s;
}

export class ChatJournal {
  constructor({ baseDir, lockFile, role, limit = JOURNAL_LIMIT, log = () => {} } = {}) {
    if (!Object.hasOwn(ROLE_NAMES, role)) throw new Error('无效归档角色');
    if (!baseDir) throw new Error('归档目录未配置');
    if (!lockFile) throw new Error('归档锁文件未配置');
    this.base = path.resolve(baseDir);
    this.lockFile = lockFile;
    this.role = role;
    this.name = ROLE_NAMES[role];
    this.limit = Math.min(JOURNAL_LIMIT, Number(limit) || JOURNAL_LIMIT);
    this.log = log;
    this.root = path.join(this.base, this.name);
    this.archiveRoot = path.join(this.root, SUB.archive);
    this.outbox = path.join(this.root, '.outbox.jsonl');
    this.statusFile = path.join(this.root, '.status.json');
    this.timer = null;
    this.retry = 0;
    this.draining = false;
    this.lastError = '';
    this.lastWriteAt = 0;
    this.todayDate = '';
    this.todayCount = 0;
    this.pendingCount = 0;
    // 容量到顶后的处理：不保留原文副本（原文仍在 conversation-archive 数据库），只保留处理游标，避免待办无限增长。
    this.quotaBlocked = false;
    this.cursor = [];
    this.liveArchiveAt = 0;
    this.backfillArchiveAt = 0;
    this.ensureLayout();
  }

  ensureLayout() {
    for (const sub of [SUB.archive, SUB.learn, SUB.note]) fs.mkdirSync(path.join(this.root, sub), { recursive: true });
    if (!fs.existsSync(this.outbox)) fs.writeFileSync(this.outbox, '', 'utf8');
    this.loadStatus();
  }

  loadStatus() {
    try {
      const s = JSON.parse(fs.readFileSync(this.statusFile, 'utf8'));
      this.lastWriteAt = Number(s.lastWriteAt) || 0;
      this.todayDate = String(s.todayDate || '');
      this.todayCount = Number(s.todayCount) || 0;
      this.lastError = String(s.lastError || '');
      this.quotaBlocked = s.quotaBlocked === true;
      this.cursor = Array.isArray(s.cursor) ? s.cursor.slice(0, 200) : [];
      this.liveArchiveAt = Number(s.liveArchiveAt) || 0;
      this.backfillArchiveAt = Number(s.backfillArchiveAt) || 0;
    } catch {}
    this.pendingCount = this.readOutbox().length;
  }

  persistStatus() {
    const payload = {
      role: this.role,
      dir: this.root,
      lastWriteAt: this.lastWriteAt,
      lastWriteAtLocal: this.lastWriteAt ? localStamp(this.lastWriteAt) : null,
      todayDate: this.todayDate,
      todayCount: this.todayCount,
      pendingCount: this.pendingCount,
      lastError: this.lastError,
      quotaBlocked: this.quotaBlocked,
      cursor: this.cursor,
      liveArchiveAt: this.liveArchiveAt,
      liveArchiveAtLocal: this.liveArchiveAt ? localStamp(this.liveArchiveAt) : null,
      backfillArchiveAt: this.backfillArchiveAt,
      updatedAt: new Date().toISOString()
    };
    try {
      const tmp = this.statusFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.statusFile);
    } catch {}
  }

  readOutbox() {
    try {
      return fs.readFileSync(this.outbox, 'utf8').split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch { return null; }
      }).filter(Boolean);
    } catch { return []; }
  }

  /** 整个随手记录文件夹（所有角色 + 既有文件）的字节数。 */
  totalBytes() {
    let total = 0;
    const walk = (dir) => {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const file = path.join(dir, ent.name);
        let st;
        try { st = fs.lstatSync(file); } catch { continue; }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) walk(file);
        else if (st.isFile()) total += st.size;
      }
    };
    walk(this.base);
    return total;
  }

  /** 同步落盘待归档事件；返回是否入队。调用方不需要 await。 */
  enqueue(kind, { key, id, sender = '', time = Date.now(), text = '', source = 'live' } = {}) {
    const messageId = String(id ?? '').trim();
    if (!messageId) return false;
    const event = {
      kind: kind === 'out' ? 'out' : 'in',
      key: String(key || ''),
      id: messageId.slice(0, 120),
      sender: oneLine(sender, 40),
      time: Number(time) || Date.now(),
      text: oneLine(text, 8000),
      source: String(source || 'live')
    };
    try {
      fs.appendFileSync(this.outbox, JSON.stringify(event) + '\n', 'utf8');
      this.pendingCount = Math.min(999999, this.pendingCount + 1);
      this.schedule(0);
      return true;
    } catch (error) {
      this.lastError = `入队失败：${error?.message ?? error}`;
      this.log(`[journal] ${this.role} 归档入队失败：${error?.message ?? error}`);
      return false;
    }
  }

  schedule(delayMs) {
    if (this.timer) return;
    const wait = Math.max(0, Number(delayMs) || 0);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, wait);
    this.timer.unref?.();
  }

  async drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      await withFileLock(this.lockFile, () => this.drainLocked());
      this.retry = 0;
    } catch (error) {
      this.lastError = String(error?.message ?? error);
      this.persistStatus();
      const backoff = Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** Math.min(this.retry, 5));
      this.retry += 1;
      this.log(`[journal] ${this.role} 归档写入失败（${backoff / 1000}s 后重试）：${this.lastError}`);
      this.schedule(backoff);
    } finally {
      this.draining = false;
    }
  }

  drainLocked() {
    const events = this.readOutbox();
    if (!events.length) { this.pendingCount = 0; return; }
    const batch = events.slice(0, MAX_EVENTS_PER_DRAIN);
    const rest = events.slice(MAX_EVENTS_PER_DRAIN);
    const leftover = [];
    let usedBytes = this.totalBytes();
    let wrote = 0;
    // 同一批次内按文件缓存已写入内容：避免每条都整文件重读（历史补归档会一次写几千条）。
    const existingCache = new Map();
    for (const event of batch) {
      try {
        const file = this.targetFile(event);
        const marker = `msg:${event.kind}:${event.id}`;
        const existing = existingCache.has(file) ? existingCache.get(file) : (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
        // 去重窗口：正文已追加但待办未确认时进程退出，重启后这里仍能命中标记，不会重复追加。
        if (existing.includes(marker)) continue;
        const line = this.renderLine(event, marker);
        const header = existing ? '' : this.renderHeader(event);
        const chunk = header + line;
        const bytes = Buffer.byteLength(chunk, 'utf8');
        if (usedBytes + bytes > this.limit) {
          this.quotaBlocked = true;
          this.cursor = this.mergeCursor(this.cursor, event);
          continue; // 不保留原文副本，只留游标；原文仍在 conversation-archive 数据库
        }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, chunk, 'utf8');
        existingCache.set(file, existing + chunk);
        usedBytes += bytes;
        wrote += 1;
        const day = dayOf(event.time);
        if (day !== this.todayDate) { this.todayDate = day; this.todayCount = 0; }
        this.todayCount += 1;
        this.lastWriteAt = Date.now();
        if (event.source === 'backfill') this.backfillArchiveAt = this.lastWriteAt;
        else this.liveArchiveAt = this.lastWriteAt;
      } catch (error) {
        this.lastError = String(error?.message ?? error);
        leftover.push(event);
      }
    }
    if (this.quotaBlocked) {
      this.lastError = '随手记录已达 20GB 总容量上限，停止新增；原文留在聊天数据库，仅保留处理游标，不会自动删除旧文件';
      this.pendingCount = 0;
      this.rewriteOutbox([]);
      this.persistStatus();
      this.log(`[journal] ${this.role} 容量已满，停止新增并保留 ${this.cursor.length} 个处理游标`);
      return;
    }
    const remaining = [...leftover, ...rest];
    this.pendingCount = remaining.length;
    this.rewriteOutbox(remaining);
    if (wrote > 0) this.lastError = '';
    this.persistStatus();
    if (remaining.length && !leftover.length) this.schedule(500); // 还有积压，继续
    if (leftover.length) this.schedule(Math.min(MAX_BACKOFF_MS, 15_000 * 2 ** Math.min(this.retry, 5)));
    if (wrote > 0) this.log(`[journal] ${this.role} 已归档 ${wrote} 条（待处理 ${remaining.length}）`);
  }

  mergeCursor(cursor, event) {
    const next = Array.isArray(cursor) ? cursor.slice() : [];
    const idx = next.findIndex((c) => String(c?.key) === String(event.key));
    const item = { key: event.key, id: event.id, kind: event.kind, time: event.time, source: event.source };
    if (idx >= 0) next[idx] = item; else next.push(item);
    return next.slice(-200);
  }

  targetFile(event) {
    const { name } = safeConversation(event.key);
    return path.join(this.archiveRoot, dayOf(event.time), `${name}.md`);
  }

  renderHeader(event) {
    const conv = oneLine(event.key, 80);
    // 跨角色归属：旧架构里多角色共用一个实例，key 会带 #persona 后缀。
    // 这类记录不按“数据库所在实例”算成本角色，必须标出来源，避免后续学习把别人的经历当自己的。
    const m = /#([a-z0-9_]+)$/i.exec(String(event.key || ''));
    const sourceRole = m && ROLE_NAMES[m[1]] ? ROLE_NAMES[m[1]] : '';
    const provenance = sourceRole && sourceRole !== this.name
      ? `\n来源：${sourceRole}（旧架构多角色路由的归档副本；角色依据=会话 key 的 persona 后缀，发送账号未经独立核验）`
      : '';
    return `# 聊天归档 · ${this.name} · ${dayOf(event.time)}\n\n会话：${conv}${provenance}\n> 桥接后台自动归档；按时间追加，含平台消息 ID 去重标记。\n\n`;
  }

  personaRoleOf(event) {
    const m = /#([a-z0-9_]+)$/i.exec(String(event?.key || ''));
    if (!m || !ROLE_NAMES[m[1]]) return null;
    const name = ROLE_NAMES[m[1]];
    return name === this.name ? null : name;
  }

  renderLine(event) {
    const dir = event.kind === 'out' ? '出站' : '入站';
    // 旧架构 persona 会话：发出去的话属于那个角色，不能按当前实例算成本角色。
    const persona = this.personaRoleOf(event);
    const who = event.kind === 'out'
      ? (persona ? `${persona}(旧架构代发)` : `${this.name}(发出)`)
      : (event.sender || '对方');
    const tag = event.source === 'backfill' ? '〔补归档〕' : '';
    return `- [${localStamp(event.time)}] ${tag}${dir} ${who}：「${event.text}」 <!-- msg:${event.kind}:${event.id} -->\n`;
  }

  rewriteOutbox(events) {
    const tmp = this.outbox + '.tmp';
    fs.mkdirSync(path.dirname(this.outbox), { recursive: true });
    fs.writeFileSync(tmp, events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''), 'utf8');
    fs.renameSync(tmp, this.outbox);
  }

  countFiles(dir) {
    let n = 0;
    const walk = (d) => {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && !ent.name.startsWith('.')) n += 1;
      }
    };
    walk(dir);
    return n;
  }

  // 重复笔记只“标记”，不删除：同一正文（忽略记录时间/标题）算重复，保留最早一份有效。
  duplicateNoteStats(dir) {
    const cache = (this._dupCache ||= new Map());
    let files = [];
    const walk = (d) => {
      let entries;
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.isFile() && /^note-[a-f0-9-]{36}\.md$/.test(ent.name)) files.push(p);
      }
    };
    walk(dir);
    if (!files.length) return { total: 0, unique: 0, duplicates: 0 };
    let newest = 0;
    for (const f of files) { try { newest = Math.max(newest, fs.statSync(f).mtimeMs); } catch {} }
    const hit = cache.get(dir);
    if (hit && hit.newest === newest) return hit.value;
    const groups = new Map();
    for (const f of files) {
      let text = '';
      try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
      // 去掉标题、角色、类型、记录时间这四行易变头信息，再比较正文。
      const body = text.split('\n').filter((line) => !/^# |^角色：|^类型：|^记录时间：/.test(line)).join('\n').trim();
      const hash = crypto.createHash('sha256').update(body).digest('hex');
      const list = groups.get(hash) || [];
      list.push({ file: f, mtime: fs.statSync(f).mtimeMs });
      groups.set(hash, list);
    }
    let duplicates = 0;
    for (const list of groups.values()) if (list.length > 1) duplicates += list.length - 1;
    const value = { total: files.length, unique: groups.size, duplicates };
    cache.set(dir, { newest, value });
    return value;
  }

  status() {
    return {
      ok: true,
      role: this.role,
      roleName: this.name,
      dir: this.root,
      archiveDir: this.archiveRoot,
      lastWriteAt: this.lastWriteAt || null,
      lastWriteAtLocal: this.lastWriteAt ? localStamp(this.lastWriteAt) : null,
      // 单独区分“新消息自动归档”和“历史补归档”，避免补归档让面板看起来一直新鲜
      liveArchiveAt: this.liveArchiveAt || null,
      liveArchiveAtLocal: this.liveArchiveAt ? localStamp(this.liveArchiveAt) : null,
      backfillArchiveAt: this.backfillArchiveAt || null,
      backfillArchiveAtLocal: this.backfillArchiveAt ? localStamp(this.backfillArchiveAt) : null,
      todayDate: this.todayDate || dayOf(Date.now()),
      todayCount: this.todayCount,
      archiveFiles: this.countFiles(this.archiveRoot),
      studyNoteFiles: this.duplicateNoteStats(path.join(this.root, SUB.learn)).unique,
      scratchNoteFiles: this.duplicateNoteStats(path.join(this.root, SUB.note)).unique,
      duplicateNoteFiles: this.duplicateNoteStats(path.join(this.root, SUB.learn)).duplicates + this.duplicateNoteStats(path.join(this.root, SUB.note)).duplicates,
      pendingCount: this.pendingCount,
      quotaBlocked: this.quotaBlocked,
      cursorCount: this.cursor.length,
      lastError: this.lastError || '',
      usedBytes: this.totalBytes(),
      limitBytes: this.limit,
      localOnly: true
    };
  }
}

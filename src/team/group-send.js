// 管理员私聊 → 零零在固定管理群发言：一次性授权的持久化状态机。
//
// 设计要点（对应决策书五～八节）：
// - 授权只绑定“来源私聊里的某一条真实管理员消息 + 执行角色 + 固定管理群 + 本次内容”，
//   不是给模型一个永久群发送权限。
// - 去重键由服务端按 (来源消息, 角色, 群, 操作类型) 计算，requestId 不参与，
//   所以换 requestId 不能重复发送。
// - 状态持久化在 SQLite：authorized → sending → sent / uncertain；
//   rejected / expired / cancelled 为终止态。进程重启后 sending 视为 uncertain。
// - 网络请求不在事务里：先用 BEGIN IMMEDIATE 原子占用，再发 QQ，最后落结果。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const GROUP_SEND_STATUS = Object.freeze({
  AUTHORIZED: 'authorized',
  SENDING: 'sending',
  SENT: 'sent',
  UNCERTAIN: 'uncertain',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled'
});

export const GROUP_SEND_ERROR = Object.freeze({
  SOURCE_TOKEN_INVALID: 'SOURCE_TOKEN_INVALID',
  INSTANCE_MISMATCH: 'INSTANCE_MISMATCH',
  LOGIN_IDENTITY_MISMATCH: 'LOGIN_IDENTITY_MISMATCH',
  OWNER_REQUIRED: 'OWNER_REQUIRED',
  SOURCE_MESSAGE_NOT_FOUND: 'SOURCE_MESSAGE_NOT_FOUND',
  AUTHORIZATION_EXPIRED: 'AUTHORIZATION_EXPIRED',
  AUTHORIZATION_SCOPE_MISMATCH: 'AUTHORIZATION_SCOPE_MISMATCH',
  GROUP_NOT_ALLOWED: 'GROUP_NOT_ALLOWED',
  GROUP_NOT_JOINED: 'GROUP_NOT_JOINED',
  SEND_PAUSED: 'SEND_PAUSED',
  DUPLICATE_REQUEST: 'DUPLICATE_REQUEST',
  SEND_UNCERTAIN: 'SEND_UNCERTAIN',
  INVALID_REQUEST: 'INVALID_REQUEST',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
});

const AUTHORIZATION_TTL_MS = 5 * 60 * 1000;

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function clean(value, max) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

/** 群发言意图解析：必须同时出现“群指代 + 明确动作”，且不是提问。 */
export function parseGroupSendIntent(text) {
  const raw = clean(text, 600);
  if (!raw) return { ok: false, reason: '来源消息是空的' };
  const groupRef = /(群里|群聊|管理群|四人群|这个群|那个群|9001000005|向群|到群)/.test(raw);
  const directive = /(帮我|帮忙|替我|给我|去|发|说|讲|问|告诉|转达|声讨|吐槽|骂|催|提醒|宣布|通知|回复|接话|带一句|喊|分享|打个招呼)/.test(raw);
  const question = /(吗|呢|能不能|可不可以|会不会|是否|怎么|为什么|为啥|如何|是不是)\s*[？?]?\s*$/.test(raw)||/^(?:你)?(?:能不能|可不可以|会不会|为什么|为啥|怎么|如何)/.test(raw);
  if (!groupRef) return { ok: false, reason: '这条消息没有提到群，不构成群发言指令' };
  if (!directive) return { ok: false, reason: '这条消息没有明确要发的内容或动作' };
  if (question) return { ok: false, reason: '这是询问，不是群发言指令' };
  return { ok: true, reason: '' };
}

function cjkBigrams(text) {
  const out = new Set();
  for (const run of String(text || '').match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  const latin = String(text || '').toLowerCase().match(/[a-z0-9_]{2,}/g) || [];
  for (const token of latin) out.add(token);
  return out;
}

/** 群消息是否仍在这条指令的范围内：至少共享一个有意义的词。 */
export function contentWithinInstruction(instruction, message) {
  const a = cjkBigrams(instruction);
  const b = cjkBigrams(message);
  if (!b.size) return { ok: false, reason: '群消息没有可核对的文字内容' };
  for (const token of b) if (a.has(token)) return { ok: true, reason: '' };
  return { ok: false, reason: '群消息内容与管理员原指令没有可核对的关联' };
}

// 管理员给出“原文”的写法：发一条：xxx / 说一句：xxx / 原话是：xxx / 「xxx」。
// 命中后这次授权就绑定到该原文，发送内容必须一字不差，不能由模型改写或省略。
const VERBATIM_PATTERNS = [
  /(?:发|说)(?:一)?(?:条|句|段|个)?(?:消息|话|内容|文案)?\s*[：:]\s*([\s\S]+)$/,
  /原话(?:是|为)?\s*[：:]\s*([\s\S]+)$/,
  /[「“"]([\s\S]{1,400})[」”"]\s*$/
];

export function extractVerbatimInstruction(instruction) {
  const raw = String(instruction || '').trim();
  if (!raw) return { mode: 'free', text: '' };
  for (const pattern of VERBATIM_PATTERNS) {
    const m = pattern.exec(raw);
    if (m && m[1]) {
      const text = m[1].trim().replace(/^[「“"]|[」”"]$/g, '').trim();
      if (text.length >= 2) return { mode: 'exact', text };
    }
  }
  return { mode: 'free', text: '' };
}

function normalizeForExact(value) {
  return String(value ?? '');
}

/**
 * 内容校验：
 * - 管理员给了原文（exact）→ 必须与原文一致（保留空白和标点，不允许漏句）。
 * - 只说“帮我组织一句/声讨一下”（free）→ 只要与指令有关联即可。
 */
export function checkContentAgainstInstruction(instruction, message) {
  const verbatim = extractVerbatimInstruction(instruction);
  if (verbatim.mode === 'exact') {
    if (normalizeForExact(message) !== normalizeForExact(verbatim.text)) {
      return { ok: false, mode: 'exact', reason: '管理员指定了原文，群消息必须一字不差，不能改写或省略句子', expected: verbatim.text };
    }
    return { ok: true, mode: 'exact', reason: '' };
  }
  if(parseGroupSendIntent(instruction).ok&&/(你来(?:说|写|组织)|你自己(?:说|写|组织|想)|你想说的|随便(?:说|聊)|打个招呼|聊(?:两句|一下)|(?:分享|聊聊|说说).{0,20}(?:你|感悟|感想|学|看|读|视频|评论)|(?:感悟|感想|学习成果).{0,16}分享)/.test(instruction))return {ok:true,mode:'free',reason:''};
  const within = contentWithinInstruction(instruction, message);
  return { ...within, mode: 'free' };
}

export class GroupSendStore {
  constructor(root, { file = '', now = () => Date.now() } = {}) {
    this.now = now;
    this.file = file || path.join(root, 'state', 'team', 'group-sends.sqlite3');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.db = new DatabaseSync(this.file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS group_sends(
        id TEXT PRIMARY KEY,
        dedupe_key TEXT UNIQUE NOT NULL,
        source_message_id TEXT NOT NULL,
        source_key TEXT NOT NULL,
        owner_qq TEXT NOT NULL,
        role TEXT NOT NULL,
        bot_qq TEXT NOT NULL,
        group_id TEXT NOT NULL,
        message TEXT NOT NULL,
        message_hash TEXT NOT NULL,
        request_id TEXT,
        status TEXT NOT NULL,
        error_code TEXT,
        error TEXT,
        qq_message_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS group_sends_status ON group_sends(status);
    `);
    // 进程重启时，处于 sending 的请求结果未知：标为 uncertain，等人工核对，不自动重发。
    try {
      this.db.prepare(`UPDATE group_sends SET status=?, error_code=?, error=?, updated_at=? WHERE status=?`)
        .run(GROUP_SEND_STATUS.UNCERTAIN, GROUP_SEND_ERROR.SEND_UNCERTAIN, '进程重启时发送未完成，结果待核对', Number(this.now()), GROUP_SEND_STATUS.SENDING);
    } catch {}
  }

  static dedupeKey({ sourceMessageId, role, groupId }) {
    return hash(['group_send', String(role), String(groupId), String(sourceMessageId)].join('|'));
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM group_sends WHERE id=?').get(String(id));
    return row ? this.view(row) : null;
  }

  bySource({ sourceMessageId, role, groupId }) {
    const row = this.db.prepare('SELECT * FROM group_sends WHERE dedupe_key=?')
      .get(GroupSendStore.dedupeKey({ sourceMessageId, role, groupId }));
    return row ? this.view(row) : null;
  }

  view(row) {
    return {
      id: row.id,
      sourceMessageId: row.source_message_id,
      sourceKey: row.source_key,
      role: row.role,
      botQQ: row.bot_qq,
      groupId: row.group_id,
      message: row.message,
      messageHash: row.message_hash,
      requestId: row.request_id || '',
      status: row.status,
      errorCode: row.error_code || '',
      error: row.error || '',
      qqMessageId: row.qq_message_id || '',
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      expiresAt: Number(row.expires_at),
      attempts: Number(row.attempts)
    };
  }

  /** 只登记一次授权；同一来源消息已被登记过就原样返回（不再新建）。 */
  record({ sourceMessageId, sourceKey, ownerQQ, role, botQQ, groupId, message, requestId }) {
    const key = GroupSendStore.dedupeKey({ sourceMessageId, role, groupId });
    const existing = this.db.prepare('SELECT * FROM group_sends WHERE dedupe_key=?').get(key);
    if (existing) return { record: this.view(existing), duplicate: true };
    const at = Number(this.now());
    const id = 'gs-' + crypto.randomBytes(8).toString('hex');
    try {
      this.db.prepare(`INSERT INTO group_sends
        (id,dedupe_key,source_message_id,source_key,owner_qq,role,bot_qq,group_id,message,message_hash,request_id,status,created_at,updated_at,expires_at,attempts)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`)
        .run(id, key, String(sourceMessageId), String(sourceKey), String(ownerQQ), String(role), String(botQQ), String(groupId),
          String(message), hash(message), String(requestId || ''), GROUP_SEND_STATUS.AUTHORIZED, at, at, at + AUTHORIZATION_TTL_MS);
    } catch (error) {
      const again = this.db.prepare('SELECT * FROM group_sends WHERE dedupe_key=?').get(key);
      if (again) return { record: this.view(again), duplicate: true };
      throw error;
    }
    return { record: this.get(id), duplicate: false };
  }

  /** 原子占用执行机会：只有把 authorized 改成 sending 的那一次调用能真正发送。 */
  claim(id) {
    const at = Number(this.now());
    const result = this.db.prepare("UPDATE group_sends SET status=?, updated_at=?, attempts=attempts+1 WHERE id=? AND status=?")
      .run(GROUP_SEND_STATUS.SENDING, at, String(id), GROUP_SEND_STATUS.AUTHORIZED);
    return Number(result.changes) === 1;
  }

  finish(id, status, { qqMessageId = '', errorCode = '', error = '' } = {}) {
    const at = Number(this.now());
    this.db.prepare('UPDATE group_sends SET status=?, updated_at=?, qq_message_id=COALESCE(NULLIF(?,\'\'),qq_message_id), error_code=COALESCE(NULLIF(?,\'\'),error_code), error=COALESCE(NULLIF(?,\'\'),error) WHERE id=?')
      .run(String(status), at, clean(qqMessageId, 80), clean(errorCode, 60), clean(error, 400), String(id));
    return this.get(id);
  }

  reject(id, errorCode, error) {
    return this.finish(id, GROUP_SEND_STATUS.REJECTED, { errorCode, error });
  }
}

export function isFinalStatus(status) {
  return [GROUP_SEND_STATUS.SENT, GROUP_SEND_STATUS.UNCERTAIN, GROUP_SEND_STATUS.REJECTED, GROUP_SEND_STATUS.EXPIRED, GROUP_SEND_STATUS.CANCELLED].includes(status);
}

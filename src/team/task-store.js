import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { OWNER_QQ, TEAM_ACCOUNTS, accountByQQ, accountByRole } from './accounts.js';

export const TASK_STATUS = Object.freeze({
  REGISTERED: 'registered',
  PENDING_DELIVERY: 'pending_delivery',
  DELIVERED: 'delivered',
  READ: 'read',
  RUNNING: 'running',
  WAITING: 'waiting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  UNCERTAIN: 'uncertain'
});

const ACTIVE = new Set([
  TASK_STATUS.REGISTERED, TASK_STATUS.PENDING_DELIVERY, TASK_STATUS.DELIVERED,
  TASK_STATUS.READ, TASK_STATUS.RUNNING, TASK_STATUS.WAITING, TASK_STATUS.UNCERTAIN
]);

const NEXT = {
  registered: new Set(['pending_delivery', 'cancelled', 'failed']),
  pending_delivery: new Set(['delivered', 'cancelled', 'failed', 'uncertain']),
  delivered: new Set(['read', 'cancelled', 'failed', 'uncertain']),
  read: new Set(['running', 'cancelled', 'failed']),
  running: new Set(['waiting', 'completed', 'failed', 'cancelled', 'uncertain']),
  waiting: new Set(['running', 'completed', 'failed', 'cancelled', 'uncertain']),
  uncertain: new Set(['running', 'completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set()
};

function nowMs() { return Date.now(); }
function clean(value, max = 4000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}
function json(value) { return JSON.stringify(value ?? null); }
function parseJson(value, fallback = null) { try { return JSON.parse(value); } catch { return fallback; } }
function hash(value) { return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

export class TeamTaskStore {
  constructor(root, { ownerQQ = OWNER_QQ, now = nowMs, file = '' } = {}) {
    this.root = path.resolve(root);
    this.ownerQQ = String(ownerQQ);
    this.now = now;
    this.dir = file ? path.dirname(path.resolve(this.root, file)) : path.join(this.root, 'state', 'team');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.file = file ? path.resolve(this.root, file) : path.join(this.dir, 'team.sqlite3');
    this.db = new DatabaseSync(this.file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        directive TEXT NOT NULL,
        authority INTEGER NOT NULL,
        source_role TEXT NOT NULL,
        source_account TEXT NOT NULL,
        source_message_id TEXT,
        source_conversation TEXT,
        target_role TEXT NOT NULL,
        target_contact TEXT,
        scope_type TEXT NOT NULL,
        scope_value TEXT,
        topic TEXT NOT NULL,
        status TEXT NOT NULL,
        parent_id TEXT,
        report_to TEXT,
        dedupe_key TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        expires_at INTEGER,
        qq_message_id TEXT,
        evidence TEXT,
        error TEXT,
        result TEXT,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS task_status ON tasks(status, updated_at);
      CREATE INDEX IF NOT EXISTS task_target ON tasks(target_role, target_contact, status);
      CREATE INDEX IF NOT EXISTS task_parent ON tasks(parent_id);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        task_id TEXT,
        from_role TEXT NOT NULL,
        to_role TEXT NOT NULL,
        body TEXT NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        delivered_at INTEGER,
        read_at INTEGER,
        qq_message_id TEXT
      );
      CREATE INDEX IF NOT EXISTS message_to ON messages(to_role, status, created_at);
      CREATE TABLE IF NOT EXISTS audit (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        actor_account TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        task_id TEXT,
        detail TEXT
      );
      CREATE INDEX IF NOT EXISTS audit_time ON audit(at);
    `);
  }

  actor(actor = {}) {
    const account = accountByQQ(actor.account || actor.botQQ || actor.qq);
    if (!account) throw new Error('未知机器人账号');
    if (actor.role && String(actor.role) !== account.role) throw new Error('声明角色与账号不一致');
    if (account.role !== 'lingling') throw new Error('只有零零账号可进入统一任务中心');
    return account;
  }

  /** 管理员和零零都可发布；优先级由服务端账号计算，不接受模型传入的 priority。 */
  issue(input = {}) {
    const authoritative = this.authorityOf(input.actor || input);
    const title = clean(input.title || input.topic, 120);
    const directive = clean(input.directive || input.text, 4000);
    const topic = clean(input.topic || title, 80);
    const kind = input.kind === 'rule' ? 'rule' : 'task';
    const targetRole = String(input.targetRole || input.role || '');
    if (!TEAM_ACCOUNTS[targetRole]) throw new Error('未知目标角色');
    if (!title || !directive) throw new Error('标题和执行指令不能为空');
    const scopeType = ['global', 'group', 'contact', 'once'].includes(input.scopeType) ? input.scopeType : 'once';
    const scopeValue = scopeType === 'group' ? clean(input.groupId || input.scopeValue, 20)
      : (scopeType === 'contact' ? clean(input.contactId || input.scopeValue, 20) : '');
    if (scopeType === 'group' && !/^[1-9]\d{0,11}$/.test(scopeValue)) throw new Error('群任务需要真实群号');
    if (scopeType === 'contact' && !/^[1-9]\d{0,11}$/.test(scopeValue)) throw new Error('联系人任务需要真实 QQ');
    const targetContact = clean(input.targetContact, 20) || (scopeType === 'contact' ? scopeValue : '');
    const sourceMessageId = clean(input.sourceMessageId, 80);
    if (!sourceMessageId) throw new Error('必须提供来源消息 ID');
    const dedupeKey = hash([authoritative.role, sourceMessageId, targetRole, targetContact, topic, directive]);
    const existing = this.db.prepare('SELECT * FROM tasks WHERE dedupe_key=?').get(dedupeKey);
    if (existing) return { ...this.row(existing), duplicate: true };

    const at = Number(this.now());
    const expiresAt = Number.isFinite(Number(input.expiresAt)) ? Number(input.expiresAt) : null;
    const conflicts = this.db.prepare(`SELECT * FROM tasks WHERE status IN ('registered','pending_delivery','delivered','read','running','waiting','uncertain')
      AND target_role=? AND target_contact IS ? AND scope_type=? AND scope_value IS ? AND topic=? ORDER BY authority DESC, created_at DESC`)
      .all(targetRole, targetContact || null, scopeType, scopeValue || null, topic).map((row) => this.row(row));
    if (conflicts.some((task) => task.priority < authoritative.priority)) {
      const error = new Error('低级指令不能覆盖有效的高级指令');
      error.code = 'TEAM_PRIORITY_CONFLICT';
      error.conflict = conflicts.filter((task) => task.priority < authoritative.priority).map((task) => task.id);
      throw error;
    }
    const id = 'task-' + crypto.randomBytes(10).toString('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const task of conflicts) {
        if (task.status !== TASK_STATUS.CANCELLED) {
          this.db.prepare('UPDATE tasks SET status=?, updated_at=?, version=version+1 WHERE id=?')
            .run(TASK_STATUS.CANCELLED, at, task.id);
          this.log(authoritative, 'supersede', task.id, { by: id, reason: 'newer_or_higher_priority' });
        }
      }
      this.db.prepare(`INSERT INTO tasks
        (id,kind,title,directive,authority,source_role,source_account,source_message_id,source_conversation,target_role,target_contact,scope_type,scope_value,topic,status,parent_id,report_to,dedupe_key,created_at,updated_at,expires_at,version)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`)
        .run(id, kind, title, directive, authoritative.priority, authoritative.role, authoritative.account, sourceMessageId,
          clean(input.sourceConversation, 120), targetRole, targetContact || null, scopeType, scopeValue || null, topic,
          TASK_STATUS.REGISTERED, clean(input.parentId, 80) || null, clean(input.reportTo, 80) || null, dedupeKey, at, at, expiresAt);
      this.db.exec('COMMIT');
      this.log(authoritative, 'issue', id, { authority: authoritative.priority, targetRole, scopeType, scopeValue });
      return this.get(id);
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  authorityOf(input = {}) {
    const account = accountByQQ(input.account || input.botQQ || input.qq);
    if (account?.role === 'lingling') return { role: 'lingling', account: account.qq, priority: 2 };
    if (String(input.account || input.qq) === this.ownerQQ) return { role: 'owner', account: this.ownerQQ, priority: 1 };
    throw new Error('只有管理员或零零账号可以发布任务');
  }

  get(id) {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(String(id));
    return row ? this.row(row) : null;
  }

  row(row) {
    return {
      id: row.id, kind: row.kind, title: row.title, directive: row.directive,
      priority: Number(row.authority), authority: Number(row.authority),
      sourceRole: row.source_role, sourceAccount: row.source_account,
      sourceMessageId: row.source_message_id, sourceConversation: row.source_conversation,
      targetRole: row.target_role, targetContact: row.target_contact,
      scopeType: row.scope_type, scopeValue: row.scope_value, topic: row.topic,
      status: row.status, parentId: row.parent_id, reportTo: row.report_to,
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at),
      expiresAt: row.expires_at ? Number(row.expires_at) : null,
      qqMessageId: row.qq_message_id, evidence: parseJson(row.evidence), error: row.error,
      result: parseJson(row.result), version: Number(row.version)
    };
  }

  transition(id, status, actor = {}, { evidence = null, error = '', result = null, qqMessageId = '' } = {}) {
    const task = this.get(id);
    if (!task) throw new Error('任务不存在');
    if (!Object.values(TASK_STATUS).includes(status)) throw new Error('未知任务状态');
    if (!NEXT[task.status]?.has(status)) throw new Error(`不允许从 ${task.status} 变为 ${status}`);
    const who = accountByQQ(actor.account || actor.qq) || (String(actor.account || actor.qq) === this.ownerQQ ? { role: 'owner', qq: this.ownerQQ } : null);
    if (!who) throw new Error('无权更新任务');
    // 目标角色可以推进“自己的”任务（已读/执行中/完成/失败），但撤销与结算管理员一级任务仍归管理员/零零。
    const isTargetRole = who.role === task.targetRole
      && ['read', 'running', 'completed', 'failed'].includes(status);
    if (who.role !== 'lingling' && String(who.qq) !== this.ownerQQ && !isTargetRole) throw new Error('无权更新任务');
    if (task.priority === 1 && who.role === 'lingling' && ['cancelled', 'completed'].includes(status)) {
      throw new Error('零零不能替管理员结算或取消一级任务');
    }
    if (status === TASK_STATUS.COMPLETED && !evidence && !result) throw new Error('完成任务必须带真实证据或结果');
    if (status === TASK_STATUS.FAILED && !clean(error)) throw new Error('失败必须说明原因');
    const at = Number(this.now());
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`UPDATE tasks SET status=?, updated_at=?, version=version+1,
        qq_message_id=COALESCE(NULLIF(?,''),qq_message_id),
        evidence=COALESCE(?,evidence), error=COALESCE(NULLIF(?,''),error), result=COALESCE(?,result) WHERE id=?`)
        .run(status, at, clean(qqMessageId, 80), evidence ? json(evidence) : null, clean(error, 1000), result ? json(result) : null, task.id);
      this.db.exec('COMMIT');
      this.log(who, status, task.id, { from: task.status });
      return this.get(task.id);
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw e;
    }
  }

  cancel(id, actor = {}) {
    const task = this.get(id);
    if (!task) throw new Error('任务不存在');
    const actorQQ = String(actor.account || actor.qq);
    const who = accountByQQ(actorQQ) || (actorQQ === this.ownerQQ ? { role: 'owner', qq: this.ownerQQ } : null);
    if (!who) throw new Error('未知操作账号');
    if (who.role === 'lingling' && task.priority < 2) throw new Error('零零不能撤销管理员一级任务');
    if (!['lingling'].includes(who.role) && String(who.qq) !== this.ownerQQ) throw new Error('无权撤销任务');
    if (!ACTIVE.has(task.status)) return { ...task, unchanged: true };
    return this.transition(id, TASK_STATUS.CANCELLED, actor, { error: clean(actor.reason, 300) || 'cancelled' });
  }

  list({ targetRole = '', status = '', limit = 100 } = {}) {
    const where = [];
    const args = [];
    if (targetRole) { where.push('target_role=?'); args.push(String(targetRole)); }
    if (status) { where.push('status=?'); args.push(String(status)); }
    const sql = 'SELECT * FROM tasks' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY created_at DESC LIMIT ?';
    args.push(Math.max(1, Math.min(500, Number(limit) || 100)));
    return this.db.prepare(sql).all(...args).map((row) => this.row(row));
  }

  /** 同一任务、同一来源、同一收件角色的内部消息去重。 */
  post({ taskId = '', fromRole, toRole, body, kind = 'note', qqMessageId = '' }) {
    if (!TEAM_ACCOUNTS[fromRole] || !TEAM_ACCOUNTS[toRole] || fromRole === toRole) throw new Error('无效内部收件角色');
    if (kind === 'order' && fromRole !== 'lingling') throw new Error('只有零零可以发二级 order');
    const text = clean(body, 2000);
    if (!text) throw new Error('内部消息不能为空');
    const id = 'msg-' + crypto.randomBytes(8).toString('hex');
    this.db.prepare('INSERT INTO messages(id,task_id,from_role,to_role,body,kind,status,created_at,qq_message_id) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id, clean(taskId, 80) || null, fromRole, toRole, text, kind, 'queued', Number(this.now()), clean(qqMessageId, 80) || null);
    this.log({ role: fromRole, qq: TEAM_ACCOUNTS[fromRole].qq }, 'message', clean(taskId, 80) || null, { toRole, kind });
    return this.message(id);
  }

  message(id) {
    const row = this.db.prepare('SELECT * FROM messages WHERE id=?').get(String(id));
    return row ? this.messageRow(row) : null;
  }

  messageRow(row) {
    return {
      id: row.id, taskId: row.task_id, fromRole: row.from_role, toRole: row.to_role,
      body: row.body, kind: row.kind, status: row.status,
      createdAt: Number(row.created_at), deliveredAt: row.delivered_at ? Number(row.delivered_at) : null,
      readAt: row.read_at ? Number(row.read_at) : null, qqMessageId: row.qq_message_id
    };
  }

  inbox(role, { limit = 30 } = {}) {
    if (!TEAM_ACCOUNTS[role]) throw new Error('未知角色');
    const rows = this.db.prepare('SELECT * FROM messages WHERE to_role=? ORDER BY created_at DESC LIMIT ?')
      .all(role, Math.max(1, Math.min(100, Number(limit) || 30)));
    return rows.map((row) => this.messageRow(row));
  }

  markMessage(id, status, { qqMessageId = '' } = {}) {
    if (!['delivered', 'read'].includes(status)) throw new Error('无效消息状态');
    const at = Number(this.now());
    this.db.prepare("UPDATE messages SET status=?, delivered_at=COALESCE(delivered_at,?), read_at=CASE WHEN ?='read' THEN ? ELSE read_at END, qq_message_id=COALESCE(NULLIF(?,''),qq_message_id) WHERE id=?")
      .run(status, at, status, at, clean(qqMessageId, 80), String(id));
    return this.message(id);
  }

  log(actor, action, taskId, detail) {
    try {
      this.db.prepare('INSERT INTO audit(id,at,actor_account,actor_role,action,task_id,detail) VALUES(?,?,?,?,?,?,?)')
        .run('audit-' + crypto.randomBytes(8).toString('hex'), Number(this.now()), String(actor?.account ?? actor?.qq ?? 'system'), String(actor?.role ?? 'system'), action, taskId || null, json(detail));
    } catch { /* 审计失败不改变业务结果 */ }
  }

  close() { try { this.db.close(); } catch {} }
}

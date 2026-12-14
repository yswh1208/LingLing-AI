import { OWNER_QQ, TEAM_ACCOUNTS, accountByQQ, accountByRole } from './accounts.js';

const ROLE_ALIASES = new Map([
  ['零零', 'lingling'], ['lingling', 'lingling'],
  ['大肥鱼', 'feiyu'], ['飞鱼', 'feiyu'], ['feiyu', 'feiyu'],
  ['夏以昼', 'xiayizhou'], ['牢夏', 'xiayizhou'], ['xiayizhou', 'xiayizhou']
]);

// 自然语言指令词：只有 @角色 + 明确动作才算下令，纯提到名字/闲聊不登记任务。
const DIRECTIVE_RE = /^(以后|下次|从现在|以后都|请|帮我|帮忙|去|先|看一下|看看|整理|查|查一下|搜索|讨论|回复|改|记住|提醒|安排|跟进|做个|写|准备|确认|把)/;

function atRoleOf(segments = []) {
  if (!Array.isArray(segments)) return '';
  const roles = new Set();
  for (const segment of segments) {
    if (segment?.type !== 'at') continue;
    const account = accountByQQ(segment?.data?.qq);
    if (account) roles.add(account.role);
  }
  return roles.size === 1 ? [...roles][0] : '';
}

function clean(value, max = 4000) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function textOf(segments = []) {
  if (!Array.isArray(segments) || segments.some((s) => !s || !['text', 'at'].includes(s.type))) return '';
  return segments.filter((s) => s.type === 'text').map((s) => String(s.data?.text ?? '')).join('').trim();
}

export class TeamGroupRouter {
  constructor({ taskStore, groupId, ownerQQ = OWNER_QQ, now = () => Date.now() } = {}) {
    this.tasks = taskStore;
    this.groupId = String(groupId || '');
    this.ownerQQ = String(ownerQQ);
    this.now = now;
  }

  commander(userId) {
    const id = String(userId || '');
    if (id === this.ownerQQ) return { role: 'owner', account: id, priority: 1, canManageRoles: true };
    const account = accountByQQ(id);
    if (account?.role === 'lingling') return { role: 'lingling', account: id, priority: 2, canManageRoles: true };
    return null;
  }

  handle(event = {}) {
    if (!this.groupId) return { handled: false, reason: '管理群尚未配置' };
    if (String(event.groupId || '') !== this.groupId) return { handled: false, reason: '不是管理群' };
    if (String(event.selfQQ || '') && !accountByQQ(event.selfQQ)) return { handled: false, reason: '未知机器人账号' };
    if (String(event.actualLoginQQ || event.selfQQ || '') !== String(event.selfQQ || '')) {
      return { handled: false, reason: '机器人登录账号与实例不一致，拒绝执行' };
    }
    // 同伴机器人的消息不作为指令；零零账号本身是二级调度者，保留其下令能力。
    const senderAccount = accountByQQ(event.userId);
    if (senderAccount && senderAccount.role !== 'lingling') return { handled: false, reason: '机器人消息不作为管理指令' };
    const actor = this.commander(event.userId);
    if (!actor) return { handled: false, reason: '只有管理员或零零可以在管理群下令' };
    const text = textOf(event.segments);
    const messageId = clean(event.messageId, 80);
    // 自然语言 + @角色：目标、行为、范围都明确时直接登记；没有明确指令词就继续当普通聊天。
    if (!text.startsWith('/')) {
      const atRole = atRoleOf(event.segments);
      if (!atRole) return { handled: false, reason: '不是群管理指令' };
      const directive = clean(text.replace(/^[\s，,、]+/, ''), 4000);
      if (!DIRECTIVE_RE.test(directive)) return { handled: false, reason: '提到角色但没有明确指令，按普通聊天处理' };
      if (!messageId) return { handled: false, reason: '缺少真实消息 ID' };
      try {
        const task = this.tasks.issue({
          account: actor.account,
          role: actor.role,
          title: directive.slice(0, 80),
          directive,
          topic: clean(event.topic || directive.slice(0, 40), 80),
          targetRole: atRole,
          scopeType: 'group',
          groupId: this.groupId,
          sourceMessageId: messageId,
          sourceConversation: `group:${this.groupId}`
        });
        return { handled: true, action: task.duplicate ? 'duplicate' : 'issue', actor, task, reply: task.duplicate ? '这条指令已经登记过' : `已登记 ${task.id}（${atRole}，优先级 ${task.priority}）` };
      } catch (error) {
        return { handled: true, action: 'deny', actor, reason: String(error?.message ?? error) };
      }
    }
    if (!messageId) return { handled: false, reason: '缺少真实消息 ID' };

    const [command, ...rest] = text.split(/\s+/);
    if (command === '/状态') {
      const tasks = this.tasks.list({ limit: 50 }).filter((task) => task.scopeType === 'group' && task.scopeValue === this.groupId);
      return { handled: true, action: 'status', actor, tasks, reply: `本群任务 ${tasks.length} 条` };
    }
    if (command === '/撤销') {
      const id = clean(rest[0], 80);
      if (!id) return { handled: true, action: 'deny', actor, reason: '缺少任务 ID' };
      try {
        const task = this.tasks.cancel(id, { account: actor.account, role: actor.role, reason: '管理群撤销' });
        return { handled: true, action: 'cancel', actor, task, reply: `已撤销 ${task.id}` };
      } catch (error) {
        return { handled: true, action: 'deny', actor, reason: String(error?.message ?? error) };
      }
    }
    if (command !== '/任务' && command !== '/安排') return { handled: false, reason: '未知群管理指令' };
    if (command === '/安排' && actor.role !== 'lingling' && actor.role !== 'owner') {
      return { handled: true, action: 'deny', actor, reason: '只有零零或管理员可以安排' };
    }
    const targetRole = ROLE_ALIASES.get(String(rest[0] || ''));
    if (!targetRole) return { handled: true, action: 'deny', actor, reason: '请写明目标角色：零零/大肥鱼/夏以昼' };
    if (targetRole === 'lingling' && actor.role === 'lingling') {
      return { handled: true, action: 'deny', actor, reason: '零零不能给自己下第二级任务' };
    }
    const directive = clean(rest.slice(1).join(' '), 4000);
    if (!directive) return { handled: true, action: 'deny', actor, reason: '任务内容为空' };
    try {
      const task = this.tasks.issue({
        account: actor.account,
        role: actor.role,
        title: directive.slice(0, 80),
        directive,
        topic: clean(event.topic || directive.slice(0, 40), 80),
        targetRole,
        scopeType: 'group',
        groupId: this.groupId,
        sourceMessageId: messageId,
        sourceConversation: `group:${this.groupId}`
      });
      return {
        handled: true,
        action: task.duplicate ? 'duplicate' : 'issue',
        actor,
        task,
        reply: task.duplicate ? '这条指令已经登记过' : `已登记 ${task.id}，优先级 ${task.priority}`
      };
    } catch (error) {
      return { handled: true, action: 'deny', actor, reason: String(error?.message ?? error) };
    }
  }

  /** 机器人自己发的消息一律不作为管理指令；防止三机器人互相触发。 */
  isBotMessage(userId) {
    return Boolean(accountByQQ(userId));
  }
}

export function parseGroupCommand(text) {
  const value = clean(text);
  if (!value.startsWith('/')) return null;
  const [command, ...rest] = value.split(/\s+/);
  return { command, rest };
}

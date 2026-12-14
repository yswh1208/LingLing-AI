import { TEAM_ACCOUNTS, OWNER_QQ, accountByRole } from './accounts.js';

// 第 9.2 节权限表的可执行版本。策略在读取/检索/附件/上下文组装之前调用。
// 这里的 targetRole 是“资料归属角色”，不是读取者。
const TRUSTED_CONTEXTS = new Set(['admin_private', 'admin_console']);
const ROLE_CONTEXTS = new Set(['role_private', 'internal_dm', 'team_group']);

function deny(reason) {
  return { allowed: false, reason, visibility: 'denied' };
}

function allow(reason, extra = {}) {
  return { allowed: true, reason, visibility: extra.visibility || 'private', ...extra };
}

export function decideRead({
  readerRole,
  readerAccount,
  context = 'role_private',
  targetRole,
  targetContact = '',
  currentContact = '',
  ownContacts = [],
  directInternal = false,
  purpose = 'read',
  destination = 'same_context'
} = {}) {
  const reader = TEAM_ACCOUNTS[String(readerRole ?? '')];
  if (!reader) return deny('未知读取角色');
  if (readerAccount && String(readerAccount) !== reader.qq) return deny('实例账号与声明角色不一致');
  if (!TEAM_ACCOUNTS[String(targetRole ?? '')]) return deny('未知资料归属角色');
  if (!ROLE_CONTEXTS.has(context) && !TRUSTED_CONTEXTS.has(context)) return deny('未知读取上下文');
  if (['export', 'handoff'].includes(purpose) && !TRUSTED_CONTEXTS.has(context)) {
    return deny('低权限上下文不能导出/转交原始资料');
  }

  if (reader.role === 'lingling') {
    if (TRUSTED_CONTEXTS.has(context)) {
      if (destination === 'group' || destination === 'other_role' || purpose === 'publish') {
        return deny('零零可读不等于可外发；完整资料只能留在管理员私聊/控制台');
      }
      return allow('零零在受信管理上下文中读取系统已保存档案', { visibility: 'owner_private' });
    }
    if (context === 'team_group' && targetRole === 'lingling' && purpose === 'group_shared') {
      return allow('群内实际共享资料', { visibility: 'team_group' });
    }
    return deny('零零只能在受信管理上下文跨角色读取');
  }

  if (reader.role === 'feiyu' || reader.role === 'xiayizhou') {
    if (targetRole === reader.role) {
      if (context === 'role_private' && purpose !== 'publish' && destination !== 'group') {
        const current = String(currentContact || '');
        const sameContact = current
          ? (String(targetContact) === current && (targetContact !== OWNER_QQ || current === OWNER_QQ))
          : ownContacts.includes(String(targetContact));
        if (sameContact) {
          return allow('读取自己在当前获准会话中的记录', { visibility: 'role_private' });
        }
        return deny('该联系人不在本角色当前获准会话');
      }
      if (context === 'team_group' && purpose === 'group_shared') {
        return allow('群内实际共享资料', { visibility: 'team_group' });
      }
      return deny('角色不能跨上下文导出自己的私人记录');
    }
    if (directInternal && context === 'internal_dm' && purpose === 'read_direct') {
      return allow('仅可读自己直接参与的那段机器人私聊', { visibility: 'direct_internal' });
    }
    return deny('大肥鱼/夏以昼不能互读，也不能读取零零与管理员的私聊');
  }
  return deny('未授权');
}

export function assertRead(options) {
  const result = decideRead(options);
  if (!result.allowed) {
    const error = new Error('跨角色读取被拒绝：' + result.reason);
    error.code = 'TEAM_PRIVACY_DENIED';
    throw error;
  }
  return result;
}

/** 任务转交只保留必要目标和约束，不携带管理员私聊原文、附件或可反查来源。 */
export function sanitizeHandoff({ title, directive, constraints = [], targetRole = '', reportTo = '' } = {}) {
  const clean = (value, max) => String(value ?? '')
    .replace(/https?:\/\/\S+/gi, '[链接已移除]')
    .replace(/(?:[A-Za-z]:\\|\/Users\/|\/home\/)[^\s]+/g, '[路径已移除]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[凭据已移除]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
  return {
    title: clean(title, 80),
    directive: clean(directive, 600),
    constraints: (Array.isArray(constraints) ? constraints : []).map((v) => clean(v, 160)).filter(Boolean).slice(0, 6),
    targetRole: TEAM_ACCOUNTS[targetRole]?.role || '',
    reportTo: clean(reportTo, 40),
    note: '只交付执行所需信息；完整私密来源不随任务转交'
  };
}

/** 读取结果的可见范围；普通群/其他角色不能拿到 owner_private 原文。 */
export function visibleFor({ visibility, destination }) {
  if (visibility === 'owner_private') return destination === 'admin_private' || destination === 'admin_console';
  if (visibility === 'direct_internal') return destination === 'internal_dm';
  if (visibility === 'role_private') return destination === 'same_role';
  if (visibility === 'team_group') return destination === 'team_group';
  return false;
}

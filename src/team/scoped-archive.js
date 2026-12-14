import { decideRead } from './privacy.js';
import { TEAM_ACCOUNTS } from './accounts.js';

// 未来的三账号档案读取入口：每个角色有自己的 archive 实例，读取前先过 9.2 策略。
// 这里不直接连生产 Archive；bridge 迁移时把三个 ConversationArchive 注入即可。
export class ScopedArchive {
  constructor({ archives, readerRole, readerAccount, ownContacts = [], directContacts = [] } = {}) {
    this.archives = archives || {};
    this.readerRole = String(readerRole || '');
    this.readerAccount = String(readerAccount || '');
    this.ownContacts = new Set((ownContacts || []).map(String));
    this.directContacts = new Set((directContacts || []).map(String));
  }

  policy({ targetRole, targetContact, currentContact = '', context = 'role_private', purpose = 'read', destination = 'same_context' }) {
    const reader = TEAM_ACCOUNTS[this.readerRole];
    if (!reader) return decideRead({ readerRole: this.readerRole, readerAccount: this.readerAccount, context, targetRole, targetContact });
    return decideRead({
      readerRole: this.readerRole,
      readerAccount: this.readerAccount,
      context,
      targetRole,
      targetContact,
      currentContact,
      ownContacts: [...this.ownContacts],
      directInternal: this.directContacts.has(String(targetContact)),
      purpose,
      destination
    });
  }

  archiveFor(targetRole) {
    const value = this.archives[String(targetRole || '')];
    if (!value || typeof value.list !== 'function') throw new Error('资料归属角色的归档实例不可用');
    return value;
  }

  list({ targetRole, targetContact, currentContact = '', context = 'role_private', purpose = 'read', after = 0, until = Date.now(), limit = 50 } = {}) {
    const policy = this.policy({ targetRole, targetContact, currentContact, context, purpose });
    if (!policy.allowed) {
      const error = new Error('跨角色读取被拒绝：' + policy.reason);
      error.code = 'TEAM_PRIVACY_DENIED';
      throw error;
    }
    const archive = this.archiveFor(targetRole);
    return archive.list(`private:${String(targetContact)}`, { after, until, limit });
  }

  search({ targetRole, targetContact, currentContact = '', context = 'role_private', query = '', limit = 8 } = {}) {
    const policy = this.policy({ targetRole, targetContact, currentContact, context, purpose: 'read' });
    if (!policy.allowed) {
      const error = new Error('跨角色检索被拒绝：' + policy.reason);
      error.code = 'TEAM_PRIVACY_DENIED';
      throw error;
    }
    const archive = this.archiveFor(targetRole);
    if (typeof archive.search !== 'function') throw new Error('该归档不支持检索');
    return archive.search(`private:${String(targetContact)}`, String(query), limit);
  }

  image({ targetRole, targetContact, currentContact = '', context = 'role_private', attachmentId } = {}) {
    const policy = this.policy({ targetRole, targetContact, currentContact, context, purpose: 'read' });
    if (!policy.allowed) {
      const error = new Error('跨角色附件读取被拒绝：' + policy.reason);
      error.code = 'TEAM_PRIVACY_DENIED';
      throw error;
    }
    const archive = this.archiveFor(targetRole);
    if (typeof archive.image !== 'function') throw new Error('该归档不支持图片读取');
    return archive.image(`private:${String(targetContact)}`, String(attachmentId));
  }
}

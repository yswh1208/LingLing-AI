import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// 联系人甲专属角色路由。只有这个联系人拥有 persona 维度；其他联系人的
// private:<QQ> 保持原样，避免改动零零/大肥鱼现有数据路径。
export const PERSONA_CONTACT_QQ = '9001000008';
export const PERSONAS = Object.freeze({
  dafeiyu: { id: 'dafeiyu', label: '大肥鱼', preset: 'dafeiyu-friend', role: 'dafeiyu-friend' },
  xiayizhou: { id: 'xiayizhou', label: '夏以昼', preset: 'xiayizhou', role: 'xiayizhou' }
});

const PRIVATE_RE = /^private:([1-9]\d{0,11})(?:#([a-z0-9_-]{1,32}))?$/;
const GROUP_RE = /^group:([1-9]\d{0,11})$/;

export function parseConversationKey(key) {
  const s = String(key ?? '').trim();
  const p = PRIVATE_RE.exec(s);
  if (p) return { kind: 'private', id: p[1], persona: p[2] || '', key: s };
  const g = GROUP_RE.exec(s);
  if (g) return { kind: 'group', id: g[1], persona: '', key: s };
  return null;
}

export function basePrivateKey(key) {
  const parsed = parseConversationKey(key);
  if (!parsed || parsed.kind !== 'private') throw new Error('无效私聊 key');
  return 'private:' + parsed.id;
}

export function personaKeyFor(qq, personaId) {
  const base = 'private:' + String(qq);
  return personaId === 'xiayizhou' ? base + '#xiayizhou' : base;
}

export function personaIdOfKey(key, { ownerQQ = '' } = {}) {
  const parsed = parseConversationKey(key);
  if (!parsed || parsed.kind !== 'private') return '';
  if (parsed.persona) return parsed.persona;
  return String(parsed.id) === String(ownerQQ) ? 'lingling' : 'dafeiyu';
}

// 生图/素材路由用：固定实例（teamInstance.role）优先，旧 #persona 后缀只作历史兼容。
// 新三账号实例使用普通 private:QQ key，如果没有这一段，夏以昼会被判成大肥鱼或零零。
export function resolveSessionPersona(key, { fixedRole = '', ownerQQ = '' } = {}) {
  const role = String(fixedRole || '');
  if (role === 'lingling' || role === 'feiyu' || role === 'xiayizhou') return role;
  if (personaIdOfKey(key, { ownerQQ }) === 'xiayizhou') return 'xiayizhou';
  return key === `private:${String(ownerQQ)}` ? 'lingling' : 'feiyu';
}

export function isManagedPersonaKey(key) {
  const parsed = parseConversationKey(key);
  return !!parsed && parsed.kind === 'private' && parsed.id === PERSONA_CONTACT_QQ;
}

export function parsePersonaCommand(text) {
  let value = String(text ?? '').trim();
  if (!value) return null;
  if (value.startsWith('／')) value = '/' + value.slice(1);
  if (value === '/撤销表达纠正') return {type:'feedback-undo'};
  if (value === '/当前角色') return { type: 'current' };
  if (value === '/角色帮助' || value === '/角色') return { type: 'help' };
  if (value === '切换夏以昼') return { type: 'switch', persona: 'xiayizhou' };
  if (value === '切换大肥鱼') return { type: 'switch', persona: 'dafeiyu' };
  const active = /^\/主动聊天[ \t\u3000]+(开|关)$/.exec(value);
  if (active) return { type: 'proactive', enabled: active[1] === '开' };
  const m = /^\/角色[ \t\u3000]+(.+)$/.exec(value);
  if (m) {
    const arg = String(m[1]).trim();
    if (arg === '夏以昼') return { type: 'switch', persona: 'xiayizhou' };
    if (arg === '大肥鱼') return { type: 'switch', persona: 'dafeiyu' };
  }
  return null;
}

// 只对可信入站事件调用：必须本人私聊、纯文本、无引用/转发；不扫描普通句子。
export function personaCommandFromEvent({ kind, id, userId, segments, contactId = PERSONA_CONTACT_QQ } = {}) {
  if (kind !== 'private' || String(id) !== String(contactId) || String(userId) !== String(contactId)) return null;
  const list = Array.isArray(segments) ? segments : [];
  if (!list.length || !list.every((s) => s && s.type === 'text')) return null;
  return parsePersonaCommand(list.map((s) => String(s.data?.text ?? '')).join('').trim());
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class PersonaRoutes {
  constructor(root) {
    this.file = path.join(root, 'state', 'persona-routes.json');
    this.data = { version: 1, contacts: {} };
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved && typeof saved === 'object' && saved.contacts && typeof saved.contacts === 'object') {
        this.data = { version: 1, contacts: { ...saved.contacts } };
      }
    } catch { /* 默认 dafeiyu */ }
  }

  route(contactKey) {
    const base = basePrivateKey(contactKey);
    const current = this.data.contacts[base];
    const persona = current?.current === 'xiayizhou' ? 'xiayizhou' : 'dafeiyu';
    return {
      contactKey: base,
      current: persona,
      epoch: Number(current?.epoch) || 0,
      updatedAt: current?.updatedAt || '',
      lastSwitchAt: current?.lastSwitchAt || '',
      lastSwitchSource: current?.lastSwitchSource || '',
      proactive: current?.proactive && typeof current.proactive === 'object' ? { ...current.proactive } : {}
    };
  }

  proactiveEnabled(contactKey, personaId) {
    const route = this.route(contactKey);
    if (!route.proactive || route.proactive[personaId] === undefined) return personaId !== 'xiayizhou';
    return route.proactive[personaId] === true;
  }

  setProactive(contactKey, personaId, enabled) {
    const base = basePrivateKey(contactKey);
    const current = this.data.contacts[base] || {};
    const proactive = { ...(current.proactive || {}), [personaId]: !!enabled };
    this.data.contacts[base] = { ...current, proactive, updatedAt: new Date().toISOString() };
    atomicWrite(this.file, this.data);
    return this.route(base);
  }

  keyForContact(contactKey) {
    const route = this.route(contactKey);
    return personaKeyFor(parseConversationKey(route.contactKey).id, route.current);
  }

  switch(contactKey, personaId, { source = '', now = Date.now() } = {}) {
    if (!PERSONAS[personaId]) throw new Error('未知角色');
    const base = basePrivateKey(contactKey);
    const current = this.route(base);
    if (current.current === personaId) return { ...current, same: true };
    const next = {
      current: personaId,
      epoch: current.epoch + 1,
      updatedAt: new Date(now).toISOString(),
      lastSwitchAt: new Date(now).toISOString(),
      lastSwitchSource: String(source || '').slice(0, 80)
    };
    this.data.contacts[base] = { ...(this.data.contacts[base] || {}), ...next };
    atomicWrite(this.file, this.data);
    return { ...this.route(base), same: false };
  }

  setRaw(contactKey, patch) {
    const base = basePrivateKey(contactKey);
    this.data.contacts[base] = { ...(this.data.contacts[base] || {}), ...(patch || {}) };
    atomicWrite(this.file, this.data);
    return this.route(base);
  }
}

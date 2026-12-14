// 三账号固定身份表。账号和角色不能由模型或群昵称决定。
export const TEAM_ACCOUNTS = Object.freeze({
  lingling: Object.freeze({
    role: 'lingling', name: '零零', qq: '9001000001',
    preset: 'lingling-private', scope: 'owner_and_team'
  }),
  feiyu: Object.freeze({
    role: 'feiyu', name: '大肥鱼', qq: '9001000002',
    preset: 'dafeiyu-friend', scope: 'approved_friends'
  }),
  xiayizhou: Object.freeze({
    role: 'xiayizhou', name: '夏以昼', qq: '9001000003',
    preset: 'xiayizhou', scope: 'owner_yimiao_team'
  })
});

export const OWNER_QQ = '9001000004';
export const YIMIAO_QQ = '9001000008';
export const TEAM_ROLES = Object.freeze(Object.keys(TEAM_ACCOUNTS));
export const TEAM_ACCOUNT_QQLIST = Object.freeze(TEAM_ROLES.map((role) => TEAM_ACCOUNTS[role].qq));

export function accountByRole(role) {
  const value = TEAM_ACCOUNTS[String(role ?? '')];
  return value ? { ...value } : null;
}

export function accountByQQ(qq) {
  const id = String(qq ?? '');
  for (const role of TEAM_ROLES) if (TEAM_ACCOUNTS[role].qq === id) return { ...TEAM_ACCOUNTS[role] };
  return null;
}

export function roleByQQ(qq) {
  return accountByQQ(qq)?.role ?? '';
}

export function isTeamQQ(qq) {
  return Boolean(accountByQQ(qq));
}

/** 登录态和期望账号不一致时必须禁止该实例对外发送。 */
export function verifyLogin(expectedQQ, actualQQ) {
  const expected = String(expectedQQ ?? '');
  const actual = String(actualQQ ?? '');
  return {
    ok: Boolean(expected && actual && expected === actual),
    expectedQQ: expected,
    actualQQ: actual,
    reason: !actual ? '未取得实际登录 QQ' : (expected !== actual ? `实际登录 ${actual} 与配置 ${expected} 不一致` : '')
  };
}

/** 复合 key：机器人账号 + 角色 + 联系人/群。旧 key 迁移时显式映射。 */
export function compositeKey({ botQQ, kind = 'private', contactId }) {
  const account = accountByQQ(botQQ);
  if (!account) throw new Error('未知机器人账号');
  if (!['private', 'group'].includes(kind)) throw new Error('无效会话类型');
  const id = String(contactId ?? '');
  if (!/^[1-9]\d{0,11}$/.test(id)) throw new Error('无效联系人/群号');
  return `bot:${account.qq}:${kind}:${id}`;
}

export function parseCompositeKey(key) {
  const m = /^bot:([1-9]\d{0,11}):(private|group):([1-9]\d{0,11})$/.exec(String(key ?? ''));
  if (!m) return null;
  const account = accountByQQ(m[1]);
  if (!account) return null;
  return { botQQ: m[1], role: account.role, kind: m[2], contactId: m[3], key: m[0] };
}

export function legacyPrivateKey(qq) {
  const id = String(qq ?? '');
  if (!/^[1-9]\d{0,11}$/.test(id)) throw new Error('无效 QQ');
  return `private:${id}`;
}

export function migrateLegacyKey(key, { botQQ } = {}) {
  const m = /^private:([1-9]\d{0,11})(?:#xiayizhou)?$/.exec(String(key ?? ''));
  if (!m) return null;
  return compositeKey({ botQQ, kind: 'private', contactId: m[1] });
}

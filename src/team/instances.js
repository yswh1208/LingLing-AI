import fs from 'node:fs';
import path from 'node:path';
import { TEAM_ACCOUNTS, TEAM_ROLES, verifyLogin } from './accounts.js';

const ROLE_PORT = Object.freeze({
  lingling: { ws: 3001, http: 3000 },
  feiyu: { ws: 3011, http: 3010 },
  xiayizhou: { ws: 3021, http: 3020 }
});

function normalizePort(value, label) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`${label} 端口无效`);
  return port;
}

function normalizeUrl(value, label, protocols = ['ws:', 'wss:', 'http:', 'https:']) {
  let url;
  try { url = new URL(String(value)); } catch { throw new Error(`${label} URL 无效`); }
  if (!protocols.includes(url.protocol)) throw new Error(`${label} 协议不允许`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(url.hostname)) throw new Error(`${label} 必须绑定本机回环地址`);
  return url;
}

export function defaultTeamInstanceConfig(root) {
  const accounts = {};
  for (const role of TEAM_ROLES) {
    const account = TEAM_ACCOUNTS[role];
    accounts[role] = {
      enabled: role === 'lingling',
      botQQ: account.qq,
      role,
      preset: account.preset,
      wsUrl: `ws://127.0.0.1:${ROLE_PORT[role].ws}`,
      httpUrl: `http://127.0.0.1:${ROLE_PORT[role].http}`,
      stateDir: path.join(root, 'state', 'accounts', role)
    };
  }
  return { version: 1, accounts, groups: { adminTeam: '' } };
}

export function validateTeamInstanceConfig(config, { root = process.cwd() } = {}) {
  if (!config || typeof config !== 'object' || !config.accounts || typeof config.accounts !== 'object') throw new Error('缺少 accounts');
  const seenQQ = new Set();
  const seenWs = new Set();
  const seenHttp = new Set();
  const accounts = {};
  for (const role of TEAM_ROLES) {
    const raw = config.accounts[role];
    if (!raw) throw new Error(`缺少 ${role} 实例`);
    const expected = TEAM_ACCOUNTS[role];
    if (String(raw.botQQ) !== expected.qq) throw new Error(`${role} 的 botQQ 必须是 ${expected.qq}`);
    if (raw.role && raw.role !== role) throw new Error(`${role} 的 role 字段不一致`);
    if (seenQQ.has(expected.qq)) throw new Error('账号 QQ 重复');
    seenQQ.add(expected.qq);
    const ws = normalizeUrl(raw.wsUrl, `${role} ws`, ['ws:', 'wss:']);
    const http = normalizeUrl(raw.httpUrl, `${role} http`, ['http:', 'https:']);
    const wsPort = normalizePort(ws.port || (ws.protocol === 'wss:' ? 443 : 80), `${role} ws`);
    const httpPort = normalizePort(http.port || 80, `${role} http`);
    if (seenWs.has(wsPort)) throw new Error('WS 端口重复');
    if (seenHttp.has(httpPort)) throw new Error('HTTP 端口重复');
    seenWs.add(wsPort); seenHttp.add(httpPort);
    const stateDir = path.resolve(root, String(raw.stateDir || `state/accounts/${role}`));
    const rel = path.relative(path.resolve(root), stateDir);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${role} stateDir 越界`);
    accounts[role] = {
      role,
      botQQ: expected.qq,
      name: expected.name,
      preset: String(raw.preset || expected.preset),
      enabled: raw.enabled === true,
      wsUrl: ws.href,
      httpUrl: http.href,
      wsPort,
      httpPort,
      accessToken: String(raw.accessToken || ''),
      stateDir
    };
  }
  const groups = config.groups && typeof config.groups === 'object' ? config.groups : {};
  const adminTeam = String(groups.adminTeam || '').trim();
  if (adminTeam && !/^[1-9]\d{0,11}$/.test(adminTeam)) throw new Error('管理群号无效');
  return { version: 1, accounts, groups: { adminTeam } };
}

export function loadTeamInstanceConfig(root, file = path.join(root, 'config.team.json')) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { ...validateTeamInstanceConfig(raw, { root }), file };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export function saveTeamInstanceConfig(root, config, file = path.join(root, 'config.team.json')) {
  const value = validateTeamInstanceConfig(config, { root });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  return { ...value, file };
}

/** probe 必须返回真实登录账号；任何不一致都禁止该实例对外发送。 */
export async function probeTeamInstances(config, probe, { timeoutMs = 5000 } = {}) {
  const results = [];
  for (const role of TEAM_ROLES) {
    const instance = config.accounts[role];
    let actual = '';
    let error = '';
    if (!instance.enabled) {
      results.push({ ...instance, status: 'disabled', actualQQ: '', error: '' });
      continue;
    }
    try {
      const value = await Promise.race([
        probe(instance),
        new Promise((_, reject) => setTimeout(() => reject(new Error('登录探测超时')), timeoutMs))
      ]);
      actual = String(value?.qq ?? value?.user_id ?? value?.userId ?? '');
    } catch (e) { error = String(e?.message ?? e); }
    const login = verifyLogin(instance.botQQ, actual);
    results.push({
      ...instance,
      actualQQ: actual,
      status: login.ok ? 'ready' : 'blocked',
      error: error || login.reason,
      canSend: login.ok
    });
  }
  return {
    ok: results.every((r) => r.status !== 'blocked'),
    accounts: results,
    blocked: results.filter((r) => r.status === 'blocked').map((r) => r.role),
    ready: results.filter((r) => r.status === 'ready').map((r) => r.role)
  };
}

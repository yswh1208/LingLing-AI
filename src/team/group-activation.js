import fs from 'node:fs';
import path from 'node:path';
import { TEAM_ROLES, TEAM_ACCOUNTS } from './accounts.js';

/** 群启用前的前置条件；任何一项不满足都不允许写 allow.groups。 */
export function evaluateGroupActivation({ config, groupCheck, root = process.cwd() } = {}) {
  const blockers = [];
  const gid = String(config?.groups?.adminTeam || '');
  if (!/^[1-9]\d{0,11}$/.test(gid)) blockers.push('缺少有效管理群号');
  if (!config?.accounts) blockers.push('缺少三实例配置');
  for (const role of TEAM_ROLES) {
    const instance = config?.accounts?.[role];
    if (!instance) { blockers.push(`${role} 实例缺失`); continue; }
    if (String(instance.botQQ) !== TEAM_ACCOUNTS[role].qq) blockers.push(`${role} QQ 配置不符`);
    if (!instance.enabled) blockers.push(`${role} 未启用`);
    if (!instance.accessToken) blockers.push(`${role} 未配置 accessToken`);
    if (!fs.existsSync(path.join(root, 'runtime', role, 'config.json'))) blockers.push(`${role} runtime 未生成`);
  }
  for (const role of TEAM_ROLES) {
    const row = groupCheck?.accounts?.find((a) => a.role === role);
    if (!row) { blockers.push(`${role} 缺少群核验结果`); continue; }
    if (row.status === 'disabled') blockers.push(`${role} 未登录（disabled）`);
    else if (row.status !== 'member') blockers.push(`${role} 不是群成员（${row.status}）`);
    else if (String(row.botQQ) !== TEAM_ACCOUNTS[role].qq) blockers.push(`${role} 群核验账号不符`);
  }
  return { ok: blockers.length === 0, groupId: gid, blockers: [...new Set(blockers)] };
}

/** 只改 runtime 配置；默认不碰当前生产 211 的 config.json。 */
export function applyGroupToRuntime({ config, groupId, root = process.cwd() } = {}) {
  const gid = String(groupId || config?.groups?.adminTeam || '');
  if (!/^[1-9]\d{0,11}$/.test(gid)) throw new Error('缺少有效群号');
  const changed = [];
  for (const role of TEAM_ROLES) {
    const file = path.join(root, 'runtime', role, 'config.json');
    if (!fs.existsSync(file)) throw new Error(`${role} runtime 配置不存在`);
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    cfg.allow = cfg.allow && typeof cfg.allow === 'object' ? cfg.allow : {};
    cfg.allow.groups = [Number(gid)];
    fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
    changed.push({ role, file, group: Number(gid) });
  }
  return changed;
}

/** 仅管理员显式要求时才打开主实例；默认 false。 */
export function applyGroupToMain({ root = process.cwd(), groupId } = {}) {
  const gid = String(groupId || '');
  if (!/^[1-9]\d{0,11}$/.test(gid)) throw new Error('缺少有效群号');
  const file = path.join(root, 'config.json');
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.allow = cfg.allow && typeof cfg.allow === 'object' ? cfg.allow : {};
  const groups = new Set((cfg.allow.groups || []).map(String));
  groups.add(gid);
  cfg.allow.groups = [...groups].map(Number);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  return { file, groups: cfg.allow.groups };
}

import fs from 'node:fs';
import path from 'node:path';
import { TEAM_ACCOUNTS } from './accounts.js';

const COPY_DIRS = ['conversation-archive', 'diary', 'contact-style', 'guest-memories'];
const ACTIVE_MARKERS = ['conversation-archive', 'diary', 'contact-style', 'guest-memories'];

function existsNonEmpty(dir) {
  try { return fs.readdirSync(dir).length > 0; } catch { return false; }
}

export function evaluatePromotion({ root = process.cwd(), role, config, force = false } = {}) {
  const blockers = [];
  const account = TEAM_ACCOUNTS[String(role || '')];
  if (!account) blockers.push('未知角色');
  const instance = config?.accounts?.[role];
  if (!instance) blockers.push('实例配置缺失');
  else {
    if (String(instance.botQQ) !== account.qq) blockers.push('实例 QQ 不符');
    if (!instance.enabled) blockers.push('实例未启用');
    if (!instance.accessToken) blockers.push('实例未配置 accessToken');
  }
  const runtimeConfig = path.join(root, 'runtime', role, 'config.json');
  if (!fs.existsSync(runtimeConfig)) blockers.push('runtime 配置不存在');
  const stageRole = path.join(root, 'state', 'team', 'migration-stage', role, 'state');
  if (!fs.existsSync(stageRole)) blockers.push('staging 不存在');
  const targetState = path.join(root, 'runtime', role, 'state');
  const active = ACTIVE_MARKERS.some((name) => existsNonEmpty(path.join(targetState, name)));
  if (active && !force) blockers.push('runtime state 已有活动数据，需 --force 并人工确认');
  return {
    ok: blockers.length === 0,
    role: String(role || ''),
    botQQ: account?.qq || '',
    stageRole,
    targetState,
    active,
    blockers: [...new Set(blockers)]
  };
}

export function promoteRole({ root = process.cwd(), role, config, force = false } = {}) {
  const gate = evaluatePromotion({ root, role, config, force });
  if (!gate.ok) {
    const error = new Error('迁移上线闸门拒绝：' + gate.blockers.join('；'));
    error.code = 'TEAM_PROMOTION_BLOCKED';
    error.blockers = gate.blockers;
    throw error;
  }
  const targetState = gate.targetState;
  const backup = path.join(root, 'state', 'team', 'promotion-backup', role + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
  if (fs.existsSync(targetState) && existsNonEmpty(targetState)) {
    fs.cpSync(targetState, backup, { recursive: true });
  }
  const copied = [];
  for (const name of COPY_DIRS) {
    const from = path.join(gate.stageRole, name);
    if (!fs.existsSync(from)) continue;
    const to = path.join(targetState, name);
    fs.mkdirSync(to, { recursive: true, mode: 0o700 });
    fs.cpSync(from, to, { recursive: true, force });
    copied.push({ name, from, to });
  }
  const manifest = { at: new Date().toISOString(), role, botQQ: gate.botQQ, copied, backup: fs.existsSync(backup) ? backup : null, note: '只复制 staging 的档案目录；未复制 sessions/team 任务' };
  fs.mkdirSync(path.join(root, 'state', 'team'), { recursive: true });
  fs.writeFileSync(path.join(root, 'state', 'team', `promotion-${role}.json`), JSON.stringify(manifest, null, 2), { encoding: 'utf8', mode: 0o600 });
  return manifest;
}

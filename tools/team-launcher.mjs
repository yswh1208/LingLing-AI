#!/usr/bin/env node
// 三账号统一启动器 / 状态面板（命令行版）。
//
//   node tools/team-launcher.mjs status
//   node tools/team-launcher.mjs start            # 启动全部已启用实例
//   node tools/team-launcher.mjs start feiyu      # 只启动大肥鱼
//   node tools/team-launcher.mjs stop  feiyu
//   node tools/team-launcher.mjs pause all|feiyu  # 暂停对外 AI 发送（立即生效，服务端）
//   node tools/team-launcher.mjs resume all|feiyu
//   node tools/team-launcher.mjs verify           # 三账号真实登录 + 管理群成员核验
//
// 说明：默认从主目录 config.json 读取零零的配置，runtime/<role>/config.json 读取其他角色。
// 三份配置各自有独立 consoleToken、state、档案；本脚本只负责启动/停止/查看，不改业务配置。
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspectBridgeProcess } from '../src/bridge-process.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEAM_FILE = path.join(root, 'config.team.json');
const MAIN_CONFIG = path.join(root, 'config.json');
const RUN_DIR = path.join(root, 'state', 'team');

const ACTION = String(process.argv[2] || 'status');
const TARGET = String(process.argv[3] || 'all');

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; }
}

const team = readJson(TEAM_FILE) || { accounts: {}, groups: {} };
const ownerQQ = String(readJson(MAIN_CONFIG)?.ownerQQ || '9001000004');

function instanceFor(role) {
  const base = role === 'lingling' ? readJson(MAIN_CONFIG) : readJson(path.join(root, 'runtime', role, 'config.json'));
  const meta = team.accounts?.[role] || {};
  if (!base) return null;
  return {
    role,
    name: meta.name || role,
    botQQ: String(meta.botQQ || base.teamInstance?.botQQ || ''),
    httpUrl: String(base.snowluma?.httpUrl || '').replace(/\/+$/, ''),
    wsUrl: String(base.snowluma?.wsUrl || ''),
    consolePort: Number(base.consolePort) || 0,
    consoleToken: String(base.consoleToken || ''),
    cwd: role === 'lingling' ? root : path.join(root, 'runtime', role),
    enabled: role === 'lingling' ? true : meta.enabled === true
  };
}

function roles() {
  return ['lingling', 'feiyu', 'xiayizhou'].map(instanceFor).filter(Boolean);
}

function probePort(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const end = (ok) => { if (done) return; done = true; socket.destroy(); resolve(ok); };
    socket.setTimeout(600);
    socket.once('connect', () => end(true));
    socket.once('error', () => end(false));
    socket.once('timeout', () => end(false));
  });
}

async function consoleApi(inst, pathName, init = {}) {
  const res = await fetch(`http://127.0.0.1:${inst.consolePort}${pathName}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-console-token': inst.consoleToken, ...(init.headers || {}) },
    signal: AbortSignal.timeout(init.timeoutMs || 8000)
  });
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body };
}

async function onebot(inst, action, params = {}) {
  const res = await fetch(`${inst.httpUrl}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(readJson(path.join(inst.cwd, 'config.json'))?.snowluma?.accessToken ? { authorization: 'Bearer ' + readJson(path.join(inst.cwd, 'config.json')).snowluma.accessToken } : {}) },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(8000)
  });
  const body = await res.json().catch(() => null);
  return body?.data ?? null;
}

function openNotebook(inst) {
  const cfg = readJson(path.join(inst.cwd, 'config.json'));
  const roleName = { lingling: '零零', feiyu: '大肥鱼', xiayizhou: '夏以昼' }[inst.role];
  const dir = cfg?.notebook?.directory ? path.join(cfg.notebook.directory, roleName) : '';
  if (!dir || !fs.existsSync(dir)) { console.log(`${inst.name}: 记录目录不存在 ${dir}`); return 1; }
  console.log(`${inst.name}: ${dir}`);
  spawn('explorer', [dir], { detached: true, stdio: 'ignore' }).unref();
  return 0;
}

// 指令中心用的记录状态：目录、最近写入、各类数量、待处理、最近错误，并区分“新消息归档”和“历史补归档”。
function notebookStatus(inst) {
  const cfg = readJson(path.join(inst.cwd, 'config.json'));
  const roleName = { lingling: '零零', feiyu: '大肥鱼', xiayizhou: '夏以昼' }[inst.role];
  const base = cfg?.notebook?.directory;
  if (!base || !roleName) return null;
  const dir = path.join(base, roleName);
  const st = readJson(path.join(dir, '.status.json')) || {};
  const count = (sub) => {
    let n = 0;
    const walk = (d) => {
      let entries; try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && !e.name.startsWith('.')) n += 1; }
    };
    walk(path.join(dir, sub));
    return n;
  };
  return {
    目录: dir,
    归档文件: count('聊天归档'),
    学习笔记: count('学习笔记'),
    随手记: count('随手记'),
    最近写入: st.lastWriteAtLocal || '（无）',
    最近自动归档: st.liveArchiveAtLocal || '尚未发生（只有历史补归档）',
    最近补归档: st.backfillArchiveAt ? new Date(st.backfillArchiveAt).toISOString() : '（无）',
    待处理: Number(st.pendingCount || 0),
    容量已满: st.quotaBlocked === true,
    最近错误: st.lastError || ''
  };
}

async function status() {
  const rows = [];
  for (const inst of roles()) {
    const listening = await probePort(inst.consolePort);
    const row = { role: inst.role, name: inst.name, 期望QQ: inst.botQQ, 控制台: listening ? 'listening' : 'down' };
    let login = null;
    try { login = await onebot(inst, 'get_login_info'); } catch (e) { row.OneBot错误 = String(e?.message || e).slice(0, 60); }
    row.实际QQ = String(login?.user_id || '');
    row.昵称 = String(login?.nickname || '');
    row.账号一致 = row.实际QQ && row.实际QQ === inst.botQQ ? 'OK' : (row.实际QQ ? '错配' : '未知');
    if (listening) {
      try {
        const { body } = await consoleApi(inst, '/api/status');
        row.模式 = body?.mode || '';
        row.DSH = body?.dshReady ? 'ready' : 'not-ready';
        row.群白名单 = (body?.allowGroups || []).join(',') || '（空）';
        row.私聊白名单 = (body?.allowPrivate || []).join(',') || '（空）';
        row.AI暂停 = body?.socialV2Paused ? 'paused' : 'running';
        row.身份门禁 = body?.identity?.ok === false ? '拒绝发送' : 'OK';
        const rv = body?.review || {};
        row.复盘 = rv.status === 'prepared_blocked'
          ? ('已准备未投递（' + (rv.blockedReason || '停止发送') + '）')
          : (rv.status || 'missing');
      } catch (e) { row.控制台错误 = String(e?.message || e).slice(0, 60); }
    }
    try { row.随手记录 = notebookStatus(inst); } catch (e) { row.随手记录 = { 错误: String(e?.message || e) }; }
    rows.push(row);
  }
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), accounts: rows }, null, 2));
  return rows;
}

function logFile(inst, kind) {
  fs.mkdirSync(path.join(inst.cwd, 'state'), { recursive: true });
  return path.join(inst.cwd, 'state', kind);
}

async function start(role) {
  const inst = instanceFor(role);
  if (!inst) { console.error(`未知角色 ${role}`); return 1; }
  if (!inst.enabled) { console.log(`${inst.name}（${role}）未在 config.team.json 标记 enabled，跳过`); return 0; }
  if (await probePort(inst.consolePort)) { console.log(`${inst.name} 控制台 ${inst.consolePort} 已在监听，跳过启动`); return 0; }
  const env = {
    ...process.env,
    // 三个 QQ 实例固定连本机 3181 的 DSH；不能继承当前开发会话的 DSH_HOME（那是另一个 DSH 数据目录，
    // 会让桥接找不到 3181 的启动令牌，表现为一直“连接 DSH 事件流”且 dshReady=false）。
    DSH_HOME: process.env.TEAM_DSH_HOME || 'C:\\Users\\USER\\Documents\\Codex\\2026-10-24\\new-chat-2\\work\\dsh-qq-test-home',
    TEAM_TASK_DB: path.join(root, 'state', 'team', 'team.sqlite3')
  };
  if (role === 'lingling') env.TEAM_GROUP_MANAGER = '1';
  const out = fs.openSync(logFile(inst, 'bridge.out.log'), 'a');
  const err = fs.openSync(logFile(inst, 'bridge.err.log'), 'a');
  const child = spawn(process.execPath, [path.join(inst.cwd, 'src', 'bridge.js')], {
    cwd: inst.cwd, env, detached: true, windowsHide: true, stdio: ['ignore', out, err]
  });
  child.unref();
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(path.join(RUN_DIR, `run-${role}.json`), JSON.stringify({ role, pid: child.pid, startedAt: new Date().toISOString(), consolePort: inst.consolePort }, null, 2));
  console.log(`已启动 ${inst.name}（${role}）pid=${child.pid} 控制台=${inst.consolePort}`);
  if (!(await waitPort(inst.consolePort, 20000))) {
    console.error(`${inst.name} 启动进程已退出或服务未就绪，请检查 bridge.err.log`);
    return 1;
  }
  return 0;
}

async function waitPort(port, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await probePort(port)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function stop(role) {
  const inst = instanceFor(role);
  if (!inst) return 1;
  const runFile = path.join(RUN_DIR, `run-${role}.json`);
  const lockFile = path.join(inst.cwd, 'state', 'bridge.lock');
  // 以 bridge.lock 为准：/api/restart 换进程后只会更新锁，run-*.json 可能还是旧 pid，
  // 而 Windows 的 pid 会被复用，按旧 run 文件杀进程可能误杀无关进程。
  const lockPid = Number((fs.existsSync(lockFile) ? fs.readFileSync(lockFile, 'utf8') : '').trim() || 0);
  let pid = lockPid && alive(lockPid) ? lockPid : Number(readJson(runFile)?.pid || 0);
  if (pid && !alive(pid)) pid = 0;
  if (!pid || !alive(pid)) {
    console.log(`${inst.name} 未在运行（pid=${pid || '无'}）`);
    try { fs.rmSync(lockFile, { force: true }); } catch {}
    return 0;
  }
  if (inspectBridgeProcess(pid, inst.cwd) !== true) {
    console.error(`${inst.name} 锁中的 PID ${pid} 未核实为本实例桥接，拒绝停止该进程`);
    return 1;
  }
  try { process.kill(pid); } catch (e) { console.error(`停止失败：${e.message}`); return 1; }
  for (let i = 0; i < 20; i++) { if (!alive(pid)) break; await new Promise((r) => setTimeout(r, 300)); }
  if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  try { fs.rmSync(lockFile, { force: true }); } catch {}
  try { fs.rmSync(runFile, { force: true }); } catch {}
  console.log(`已停止 ${inst.name}（${role}）`);
  return 0;
}

async function setPaused(role, paused) {
  const targets = role === 'all' ? roles() : [instanceFor(role)].filter(Boolean);
  for (const inst of targets) {
    if (!(await probePort(inst.consolePort))) { console.log(`${inst.name} 未运行，跳过`); continue; }
    const { status: code, body } = await consoleApi(inst, '/api/socialV2/activity', { method: 'POST', body: JSON.stringify({ paused }) });
    console.log(`${inst.name}: HTTP ${code} ${JSON.stringify(body)}`);
  }
  return 0;
}

async function verify() {
  const groupId = String(team.groups?.adminTeam || '');
  const out = { groupId, accounts: [] };
  for (const inst of roles()) {
    const row = { role: inst.role, expectedQQ: inst.botQQ };
    try {
      const login = await onebot(inst, 'get_login_info');
      row.actualQQ = String(login?.user_id || '');
      row.loginOk = row.actualQQ === inst.botQQ;
      const groups = await onebot(inst, 'get_group_list');
      row.inGroup = Array.isArray(groups) && groups.some((g) => String(g.group_id) === groupId);
      if (groupId) {
        const members = await onebot(inst, 'get_group_member_list', { group_id: Number(groupId) });
        row.memberCount = Array.isArray(members) ? members.length : 0;
        row.ownerInGroup = Array.isArray(members) && members.some((m) => String(m.user_id) === ownerQQ);
      }
    } catch (e) { row.error = String(e?.message || e).slice(0, 120); }
    out.accounts.push(row);
  }
  out.ok = out.accounts.every((a) => a.loginOk && a.inGroup);
  console.log(JSON.stringify(out, null, 2));
  return out.ok ? 0 : 1;
}

const main = async () => {
  if (ACTION === 'status') { await status(); return 0; }
  if (ACTION === 'start') {
    // 统一启动协调：先确保 3181 只有一个有效实例，再启动桥接。
    try {
      execFileSync(process.execPath, [path.join(root, 'tools', 'dsh-coordinator.mjs'), 'ensure', '--source', 'team-launcher'], {
        cwd: root, stdio: 'inherit', windowsHide: true,
      });
    } catch (error) {
      console.error('DSH 启动协调失败：' + (error?.message || error));
      return 1;
    }
    const targets = TARGET === 'all' ? ['lingling', 'feiyu', 'xiayizhou'] : [TARGET];
    let startCode = 0;
    for (const r of targets) startCode = Math.max(startCode, await start(r));
    await status();
    return startCode;
  }
  if (ACTION === 'stop') {
    const targets = TARGET === 'all' ? ['feiyu', 'xiayizhou'] : [TARGET];
    for (const r of targets) await stop(r);
    return 0;
  }
  if (ACTION === 'pause') return setPaused(TARGET, true);
  if (ACTION === 'resume') return setPaused(TARGET, false);
  if (ACTION === 'open') {
    const targets = TARGET === 'all' ? ['lingling', 'feiyu', 'xiayizhou'] : [TARGET];
    let code = 0;
    for (const r of targets) { const inst = instanceFor(r); if (!inst) { console.error(`未知角色 ${r}`); code = 1; continue; } code = Math.max(code, openNotebook(inst)); }
    return code;
  }
  if (ACTION === 'verify') return (await verify()) ? 0 : 1;
  console.error('用法：node tools/team-launcher.mjs status|start|stop|pause|resume|open|verify [role|all]');
  return 2;
};

main().then((code) => { process.exitCode = code; }).catch((error) => { console.error('launcher error:', error?.message || error); process.exitCode = 1; });

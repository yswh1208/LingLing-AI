#!/usr/bin/env node
/**
 * DSH 3181 启动协调器（本地修复，2026-11-01）
 *
 * 目标：手动、一键启动、桥接自愈共用同一套启动逻辑，避免并发拉起两个实例。
 *
 * 用法：
 *   node tools/dsh-coordinator.mjs status
 *   node tools/dsh-coordinator.mjs ensure  [--source manual|self-heal|team-launcher|launch-bat]
 *   node tools/dsh-coordinator.mjs restart [--source manual|...]
 *   node tools/dsh-coordinator.mjs stop    [--source ...]
 *   node tools/dsh-coordinator.mjs self-test
 *
 * 关键点：
 *   - 环境变量按 Windows 大小写不敏感规则去重；NO_PROXY/no_proxy 合并而不是丢弃；
 *   - 锁文件 state/dsh-3181.lock.json，记录 pid/启动中/运行中/来源；
 *   - 进程身份用 PID + CommandLine 校验，不只看“端口还没开”；
 *   - 维护标志 state/dsh-3181.maintenance.json，自愈看到就跳过；
 *   - 直接 spawn Electron exe（ELECTRON_RUN_AS_NODE=1），不再用 cmd /c start。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const DSH_HOME = process.env.DSH_COORD_HOME || 'C:\\Users\\USER\\Documents\\Codex\\2026-10-24\\new-chat-2\\work\\dsh-qq-test-home';
// DSH NEXT 2.0.22-next carries Harness 0.2.2-rc.1; use its packaged CLI bootstrap.
const EXE = process.env.DSH_COORD_EXE || 'C:\\Users\\USER\\AppData\\Local\\Programs\\DSH NEXT\\DSH NEXT.exe';
const CLI = process.env.DSH_COORD_CLI || 'C:\\Users\\USER\\AppData\\Local\\Programs\\DSH NEXT\\resources\\app.asar\\lib\\desktop-cli.js';
const PORT = Number(process.env.DSH_COORD_PORT || 3181);
const PROFILE = process.env.DSH_COORD_PROFILE || 'qq-test';
const LOCK = path.join(STATE_DIR, 'dsh-3181.lock.json');
const MAINT = path.join(STATE_DIR, 'dsh-3181.maintenance.json');
const OUT_LOG = path.join(DSH_HOME, 'guard', 'logs', 'server-qq-test.out.log');
const ERR_LOG = path.join(DSH_HOME, 'guard', 'logs', 'server-qq-test.err.log');
const STARTUP_TIMEOUT_MS = Number(process.env.DSH_COORD_STARTUP_TIMEOUT_MS || 120000);
const MAINTENANCE_MS = Number(process.env.DSH_COORD_MAINTENANCE_MS || 10 * 60 * 1000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function dedupeEnv(env) {
  const groups = new Map();
  for (const [key, value] of Object.entries(env || {})) {
    if (value === undefined || value === null) continue;
    const upper = key.toUpperCase();
    if (!groups.has(upper)) groups.set(upper, []);
    groups.get(upper).push({ key, value: String(value) });
  }
  const out = {};
  for (const [upper, entries] of groups) {
    const upperEntry = entries.find((entry) => entry.key === upper && entry.value !== '');
    const firstNonEmpty = entries.find((entry) => entry.value !== '');
    const chosenKey = upperEntry?.key || firstNonEmpty?.key || entries[0].key;
    if (upper === 'NO_PROXY') {
      const parts = [];
      const seen = new Set();
      for (const entry of entries) {
        for (const part of entry.value.split(',')) {
          const item = part.trim();
          if (item && !seen.has(item.toLowerCase())) {
            seen.add(item.toLowerCase());
            parts.push(item);
          }
        }
      }
      out.NO_PROXY = parts.join(',');
    } else {
      out[chosenKey] = (upperEntry || firstNonEmpty || entries[0]).value;
    }
  }
  return out;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

export function processInfo(pid) {
  try {
    const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}" | Select-Object ProcessId,Name,CommandLine,CreationDate | ConvertTo-Json -Compress`;
    const text = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
    }).trim();
    if (!text) return null;
    const info = JSON.parse(text);
    return {
      pid: Number(info.ProcessId),
      name: String(info.Name || ''),
      commandLine: String(info.CommandLine || ''),
      creationDate: String(info.CreationDate || ''),
    };
  } catch {
    return null;
  }
}

function isDshInfo(info, port = PORT, profile = PROFILE) {
  if (!info) return false;
  // Recognize the previous executable too so a migration restart can stop it.
  return [path.basename(EXE).toLowerCase(), 'deepseek harness.exe'].includes(info.name.toLowerCase())
    && info.commandLine.includes(`--profile ${profile}`)
    && info.commandLine.includes(`--port ${port}`);
}

function isDshPid(pid) {
  return isDshInfo(processInfo(pid));
}

export function portOwner(port = PORT) {
  try {
    const text = execFileSync('netstat.exe', ['-ano'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      if (!line.includes('LISTENING')) continue;
      const cols = line.trim().split(/\s+/);
      if (cols.length < 5) continue;
      const local = cols[1];
      if (local.endsWith(`:${port}`)) return Number(cols[cols.length - 1]);
    }
  } catch {
    // fall through
  }
  return null;
}

async function httpReady(port = PORT) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) });
    await res.text().catch(() => '');
    return true;
  } catch {
    return false;
  }
}

export function maintenanceActive(now = Date.now()) {
  const flag = readJson(MAINT);
  if (!flag || !Number.isFinite(Number(flag.until))) return null;
  if (Number(flag.until) <= now) return null;
  return flag;
}

function setMaintenance(source, reason, untilMs = MAINTENANCE_MS) {
  const now = Date.now();
  writeJsonAtomic(MAINT, { source, reason, pid: process.pid, at: now, until: now + untilMs });
}

function clearMaintenance() {
  try { fs.unlinkSync(MAINT); } catch {}
}

function lockRecord(pid, source, state, extra = {}) {
  return {
    pid,
    port: PORT,
    profile: PROFILE,
    source,
    state,
    at: Date.now(),
    host: process.env.COMPUTERNAME || '',
    ...extra,
  };
}

function removeLock() {
  try { fs.unlinkSync(LOCK); } catch {}
}

function lockSummary() {
  const lock = readJson(LOCK);
  if (!lock) return null;
  const ageMs = Date.now() - Number(lock.at || 0);
  const alive = pidAlive(lock.pid);
  const info = alive ? processInfo(lock.pid) : null;
  return { ...lock, ageMs, alive, identity: isDshInfo(info), info };
}

/**
 * 尝试拿锁。返回 { acquired:true, lock } 或 { acquired:false, existing }。
 * 已存在的锁如果进程已退出/身份不符/超时，会被清理后重试。
 */
export async function acquireLock(source, { waitMs = STARTUP_TIMEOUT_MS } = {}) {
  const deadline = Date.now() + waitMs;
  let lastExisting = null;
  while (Date.now() < deadline) {
    const current = lockSummary();
    if (!current) {
      try {
        fs.mkdirSync(STATE_DIR, { recursive: true });
        const record = lockRecord(null, source, 'reserving', { ownerPid: process.pid });
        fs.writeFileSync(LOCK, JSON.stringify(record, null, 2), { flag: 'wx' });
        return { acquired: true, lock: record };
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
        await sleep(120);
        continue;
      }
    }
    lastExisting = current;
    if (!current.pid) {
      // 只预约、还没 spawn：短时间等它写 pid；预约进程死了就清掉。
      if (current.state === 'reserving' && current.ageMs < 15000 && pidAlive(current.ownerPid)) {
        await sleep(120);
        continue;
      }
      removeLock();
      continue;
    }
    if (!current.alive) {
      removeLock();
      continue;
    }
    if (!current.identity) {
      // PID 被其他程序复用：不能当作我们的启动中实例。
      removeLock();
      continue;
    }
    const owner = portOwner(PORT);
    if (owner === current.pid && (await httpReady(PORT))) {
      return { acquired: false, existing: current, ready: true };
    }
    if (current.state === 'starting' && current.ageMs < STARTUP_TIMEOUT_MS) {
      await sleep(250);
      continue;
    }
    if (current.ageMs > STARTUP_TIMEOUT_MS * 2) {
      // 进程还在但两倍超时仍未监听：视为失效锁，交给上层处理（不盲目杀进程）。
      removeLock();
      continue;
    }
    await sleep(250);
  }
  return { acquired: false, existing: lastExisting, ready: false, timeout: true };
}

async function waitReady(pid, timeoutMs = STARTUP_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return { ok: false, error: 'process-exited' };
    const owner = portOwner(PORT);
    const info = processInfo(pid);
    if (owner && owner !== pid) {
      const ownerInfo = processInfo(owner);
      if (isDshInfo(ownerInfo)) return { ok: true, pid: owner, adopted: true };
    }
    if (owner === pid && (await httpReady(PORT))) return { ok: true, pid };
    await sleep(500);
  }
  return { ok: false, error: 'timeout' };
}

function startService(source) {
  fs.mkdirSync(path.dirname(OUT_LOG), { recursive: true });
  const outFd = fs.openSync(OUT_LOG, 'a');
  const errFd = fs.openSync(ERR_LOG, 'a');
  const env = dedupeEnv(process.env);
  env.ELECTRON_RUN_AS_NODE = '1';
  env.DSH_HOME = DSH_HOME;
  const args = ['--expose-internals', CLI, '--profile', PROFILE, '--host', '127.0.0.1', '--port', String(PORT), '--no-open'];
  const child = spawn(EXE, args, {
    cwd: DSH_HOME,
    env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', outFd, errFd],
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  try { fs.closeSync(errFd); } catch {}
  return child;
}

export async function ensure(source = 'manual') {
  const maint = maintenanceActive();
  if (maint) {
    if (source === 'self-heal') {
      return { ok: true, skipped: true, reason: 'maintenance', maintenance: maint };
    }
    // 维护重启进行中：等它完成，不要另起一个。
    for (let i = 0; i < 120; i++) {
      if (!maintenanceActive()) break;
      const owner = portOwner(PORT);
      if (owner && isDshPid(owner) && (await httpReady(PORT))) {
        return { ok: true, adopted: true, pid: owner, duringMaintenance: true };
      }
      await sleep(500);
    }
  }

  const acquired = await acquireLock(source);
  if (!acquired.acquired) {
    if (acquired.ready) {
      return { ok: true, reused: true, pid: acquired.existing.pid, lock: acquired.existing };
    }
    if (acquired.timeout) {
      return { ok: false, error: 'lock-timeout', existing: acquired.existing };
    }
    return { ok: false, error: 'lock-busy', existing: acquired.existing };
  }

  const lock = acquired.lock;
  try {
    const owner = portOwner(PORT);
    if (owner) {
      const ownerInfo = processInfo(owner);
      if (isDshInfo(ownerInfo)) {
        writeJsonAtomic(LOCK, lockRecord(owner, source, 'running', { adopted: true }));
        const ready = await waitReady(owner, 15000);
        if (!ready.ok) throw new Error(`adopted DSH not ready: ${ready.error}`);
        return { ok: true, adopted: true, pid: owner };
      }
      throw new Error(`port ${PORT} occupied by foreign process ${owner} (${ownerInfo?.name || 'unknown'})`);
    }

    const child = startService(source);
    writeJsonAtomic(LOCK, lockRecord(child.pid, source, 'starting'));
    const ready = await waitReady(child.pid);
    if (!ready.ok) {
      removeLock();
      throw new Error(`DSH failed to become ready: ${ready.error}`);
    }
    writeJsonAtomic(LOCK, lockRecord(ready.pid, source, 'running'));
    return { ok: true, started: true, pid: ready.pid };
  } catch (error) {
    const current = readJson(LOCK);
    if (current?.pid && pidAlive(current.pid) && isDshPid(current.pid)) {
      writeJsonAtomic(LOCK, lockRecord(current.pid, source, 'starting', { error: String(error?.message || error) }));
    } else {
      removeLock();
    }
    return { ok: false, error: String(error?.message || error) };
  }
}

async function stopPid(pid) {
  if (!pidAlive(pid)) return true;
  try { process.kill(pid); } catch {}
  for (let i = 0; i < 40; i++) {
    if (!pidAlive(pid)) return true;
    await sleep(250);
  }
  try {
    execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
  } catch {}
  for (let i = 0; i < 20; i++) {
    if (!pidAlive(pid)) return true;
    await sleep(250);
  }
  return !pidAlive(pid);
}

export async function restart(source = 'manual') {
  setMaintenance(source, 'manual restart');
  try {
    const lock = lockSummary();
    const owner = portOwner(PORT);
    let target = null;
    if (lock?.alive && lock.identity) target = lock.pid;
    else if (owner && isDshPid(owner)) target = owner;
    if (target) {
      const info = processInfo(target);
      if (!isDshInfo(info)) throw new Error(`refuse to stop non-DSH pid ${target}`);
      const stopped = await stopPid(target);
      if (!stopped) throw new Error(`failed to stop DSH pid ${target}`);
    }
    removeLock();
    for (let i = 0; i < 40; i++) {
      if (!portOwner(PORT)) break;
      await sleep(250);
    }
    if (portOwner(PORT)) throw new Error(`port ${PORT} still occupied after stop`);

    const result = await ensure(source);
    if (!result.ok) throw new Error(`restart start failed: ${result.error}`);
    clearMaintenance();
    return { ...result, restarted: true, stoppedPid: target || null };
  } catch (error) {
    // 保留维护标志，避免自愈在失败窗口抢跑；到期自动失效。
    return { ok: false, error: String(error?.message || error), maintenance: maintenanceActive() };
  }
}

export async function stop(source = 'manual') {
  setMaintenance(source, 'manual stop', 2 * 60 * 1000);
  try {
    const lock = lockSummary();
    const owner = portOwner(PORT);
    const target = lock?.identity ? lock.pid : owner && isDshPid(owner) ? owner : null;
    if (target) {
      const info = processInfo(target);
      if (!isDshInfo(info)) throw new Error(`refuse to stop non-DSH pid ${target}`);
      await stopPid(target);
    }
    removeLock();
    clearMaintenance();
    return { ok: true, stoppedPid: target };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  }
}

export async function status() {
  const lock = lockSummary();
  const owner = portOwner(PORT);
  const ownerInfo = owner ? processInfo(owner) : null;
  const http = owner ? await httpReady(PORT) : false;
  return {
    ok: true,
    executable: EXE,
    cli: CLI,
    port: PORT,
    portOwner: owner,
    portOwnerIsDsh: isDshInfo(ownerInfo),
    portOwnerName: ownerInfo?.name || null,
    http,
    lock,
    maintenance: maintenanceActive(),
    envDuplicates: Object.keys(process.env).filter((key) => key.toLowerCase() === 'no_proxy' || key.toLowerCase() === 'path').length,
  };
}

function selfTest() {
  const deduped = dedupeEnv({
    NO_PROXY: 'localhost,127.0.0.1',
    no_proxy: '192.168.1.10/8,127.0.0.1',
    Path: 'C:\\A',
    PATH: 'C:\\B',
    HTTP_PROXY: 'http://127.0.0.1:7897',
    http_proxy: 'http://127.0.0.1:7898',
  });
  const keys = Object.keys(deduped).map((key) => key.toUpperCase());
  const unique = new Set(keys);
  const assertions = [
    ['dedupe unique keys', unique.size === keys.length],
    ['NO_PROXY merged', deduped.NO_PROXY === 'localhost,127.0.0.1,192.168.1.10/8'],
    ['PATH single key', Object.keys(deduped).filter((key) => key.toUpperCase() === 'PATH').length === 1],
    ['HTTP_PROXY single key', Object.keys(deduped).filter((key) => key.toUpperCase() === 'HTTP_PROXY').length === 1],
    ['NEXT process identity', isDshInfo({ name: path.basename(EXE), commandLine: `"${CLI}" --profile ${PROFILE} --port ${PORT}` })],
    ['legacy process can be stopped for migration', isDshInfo({ name: 'DeepSeek Harness.exe', commandLine: `legacy --profile ${PROFILE} --port ${PORT}` })],
    ['unrelated process rejected', !isDshInfo({ name: 'other.exe', commandLine: `--profile ${PROFILE} --port ${PORT}` })],
    ['different profile rejected', !isDshInfo({ name: path.basename(EXE), commandLine: `--profile another-profile --port ${PORT}` })],
    ['different port rejected', !isDshInfo({ name: path.basename(EXE), commandLine: `--profile ${PROFILE} --port 3199` })],
  ];
  const failures = assertions.filter(([, ok]) => !ok);
  for (const [name, ok] of assertions) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (failures.length) {
    process.exitCode = 1;
    return { ok: false, failures: failures.map(([name]) => name) };
  }
  console.log('ALL COORDINATOR SELF-TESTS PASSED');
  return { ok: true };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const action = process.argv[2] || 'status';
  const sourceIndex = process.argv.indexOf('--source');
  const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : 'manual';

  const handlers = { status, ensure: () => ensure(source), restart: () => restart(source), stop: () => stop(source), 'self-test': selfTest };
  const handler = handlers[action];
  if (!handler) {
    console.error('用法：node tools/dsh-coordinator.mjs status|ensure|restart|stop|self-test [--source manual|self-heal|team-launcher|launch-bat]');
    process.exit(2);
  }
  const result = await handler();
  console.log(JSON.stringify(result, null, 2));
  if (result && result.ok === false) process.exitCode = 1;
}

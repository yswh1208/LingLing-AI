import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'phone');
const FILE = path.join(DIR, 'tasks.json');

const STATES = ['pending', 'dialing', 'answered', 'hungup', 'failed', 'canceled', 'missed'];

function ensure() { fs.mkdirSync(DIR, { recursive: true }); }
export function readTasks() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { tasks: [] }; } }
function writeTasks(d) { ensure(); const t = FILE + '.tmp-' + process.pid; fs.writeFileSync(t, JSON.stringify(d, null, 2), 'utf8'); fs.renameSync(t, FILE); }

// 统一按北京时间存，避免夏令时/时区混乱
export function beijingIso(value = new Date()) {
  const d = value instanceof Date ? value : new Date(value);
  return d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(' ', 'T') + '+08:00';
}

export function createTask({ at, targetQQ, note = '', executor = 'mock' }) {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) throw new Error('时间格式不正确');
  const data = readTasks();
  const task = {
    id: 'call_' + crypto.randomBytes(4).toString('hex'),
    at: beijingIso(when),
    atMs: when.getTime(),
    targetQQ: String(targetQQ),
    note,
    executor,
    state: 'pending',
    attempts: 0,
    createdAt: beijingIso(),
    updatedAt: beijingIso(),
    log: []
  };
  data.tasks.push(task);
  writeTasks(data);
  return task;
}

export function patchTask(id, patch) {
  const data = readTasks();
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return null;
  Object.assign(t, patch, { updatedAt: beijingIso() });
  if (patch.logLine) { t.log.push(beijingIso() + ' ' + patch.logLine); delete t.logLine; }
  writeTasks(data);
  return t;
}

export function appendLog(id, line) {
  return patchTask(id, { logLine: line });
}

export function listTasks(limit = 20) {
  return readTasks().tasks.slice(-limit).reverse();
}

export function getTask(id) { return readTasks().tasks.find((x) => x.id === id) ?? null; }

export function cancelTask(id) {
  const t = getTask(id);
  if (!t) throw new Error('找不到这个闹钟');
  if (['hungup', 'failed', 'canceled', 'missed'].includes(t.state)) throw new Error('这个闹钟已经结束了：' + t.state);
  return patchTask(id, { state: 'canceled', logLine: '用户取消' });
}

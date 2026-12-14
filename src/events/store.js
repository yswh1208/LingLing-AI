import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'events');
const FILE = path.join(DIR, 'events.json');

export const STATUSES = ['planned', 'doing', 'done', 'canceled'];
export const SOURCE_KINDS = ['tool_activity', 'user_provided', 'roleplay_fiction'];

function ensure() { fs.mkdirSync(DIR, { recursive: true }); }

function readAll() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { events: [] }; }
}

function writeAll(data) {
  ensure();
  const tmp = FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

// 任何时间统一换算成北京时间字符串，避免 UTC 被当成当地时刻导致"深夜配正午"
export function toShanghaiIso(value) {
  const d = value === undefined || value === null || value === '' ? new Date() : new Date(value);
  if (Number.isNaN(d.getTime())) return shanghaiNow();
  const s = d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(' ', 'T');
  return s + '+08:00';
}

export function shanghaiNow() {
  const d = new Date();
  const s = d.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).replace(' ', 'T');
  return s + '+08:00';
}

export function dateKey(iso = shanghaiNow()) {
  return String(iso).slice(0, 10);
}

export function slotOf(iso = shanghaiNow()) {
  const h = Number(String(iso).slice(11, 13));
  if (h < 5) return 'night';
  if (h < 9) return 'early';
  if (h < 12) return 'morning';
  if (h < 14) return 'noon';
  if (h < 18) return 'afternoon';
  if (h < 22) return 'evening';
  return 'night';
}

export function newEventId(iso = shanghaiNow()) {
  return 'evt_' + dateKey(iso).replace(/-/g, '') + '_' + crypto.randomBytes(4).toString('hex');
}

export function normalizeEvent(input = {}) {
  const at = toShanghaiIso(input.at);
  const status = STATUSES.includes(input.status) ? input.status : 'planned';
  const sourceKind = SOURCE_KINDS.includes(input.sourceKind) ? input.sourceKind : 'roleplay_fiction';
  return {
    eventId: input.eventId || newEventId(at),
    at,
    date: input.date || dateKey(at),
    slot: input.slot || slotOf(at),
    location: String(input.location || '').slice(0, 60),
    status,
    sourceKind,
    title: String(input.title || '').slice(0, 80),
    summaryPublic: String(input.summaryPublic || '').slice(0, 300),
    detail: String(input.detail || '').slice(0, 2000),
    opinion: String(input.opinion || '').slice(0, 600),
    reflection: String(input.reflection || '').slice(0, 600),
    reading: input.reading || null,
    participants: Array.isArray(input.participants) ? input.participants.slice(0, 5) : ['self'],
    links: {
      diary: input.links?.diary ?? [],
      images: input.links?.images ?? [],
      qqMessages: input.links?.qqMessages ?? [],
      qzonePosts: input.links?.qzonePosts ?? []
    },
    updatedAt: shanghaiNow()
  };
}

export function createEvent(input) {
  const data = readAll();
  if (input.eventId && data.events.some(e => e.eventId === input.eventId)) return data.events.find(e => e.eventId === input.eventId);
  const evt = normalizeEvent(input);
  data.events.push(evt);
  writeAll(data);
  return evt;
}

export function getEvent(eventId) {
  return readAll().events.find((e) => e.eventId === eventId) ?? null;
}

export function updateEvent(eventId, patch = {}) {
  const data = readAll();
  const idx = data.events.findIndex((e) => e.eventId === eventId);
  if (idx < 0) return null;
  const cur = data.events[idx];
  const next = { ...cur };
  for (const k of ['status', 'title', 'summaryPublic', 'detail', 'location', 'slot', 'sourceKind', 'opinion', 'reflection']) {
    if (patch[k] !== undefined) next[k] = patch[k];
  }
  if (patch.links) {
    next.links = { ...cur.links };
    for (const k of Object.keys(next.links)) {
      if (Array.isArray(patch.links[k])) {
        next.links[k] = [...new Set([...(next.links[k] || []), ...patch.links[k]])];
      }
    }
  }
  next.updatedAt = shanghaiNow();
  data.events[idx] = next;
  writeAll(data);
  return next;
}

export function linkEvent(eventId, links) {
  return updateEvent(eventId, { links });
}

export function recentEvents(limit = 10) {
  return readAll().events.slice(-Math.max(1, limit)).reverse();
}

export function findEventForImage(imageId) {
  return readAll().events.find((e) => (e.links?.images || []).includes(imageId)) ?? null;
}

// 一致性检查：状态与措辞、时间与场景
export function checkConsistency(evt) {
  const problems = [];
  if (!evt) return ['事件不存在'];
  if (evt.status === 'planned' && /完成|做完了|已经做/.test(evt.summaryPublic)) problems.push('状态是"计划中"，但摘要写成已完成');
  if (evt.status !== 'done' && /完成|做完了/.test(evt.summaryPublic)) problems.push('未完成却宣称完成');
  if (evt.slot === 'night' && /正午|中午|阳光正好/.test(evt.summaryPublic)) problems.push('深夜事件配了正午场景描述');
  if (!evt.location) problems.push('缺少地点');
  return problems;
}

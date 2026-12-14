import fs from 'node:fs';
import path from 'node:path';
import { LEISURE_DIR, readJson, writeJsonAtomic, ensureDir } from './paths.js';
import { recentMedia } from './store.js';

const FILE = path.join(LEISURE_DIR, 'shared-videos.json');
const DEDUP_DAYS = 7;

function load() { const j = readJson(FILE, null); return j && typeof j === 'object' ? j : { shares: [] }; }
function save(d) { ensureDir(LEISURE_DIR); writeJsonAtomic(FILE, d); }

const SETTINGS = path.join(LEISURE_DIR, 'share-settings.json');
export function readShareSettings() {
  const j = readJson(SETTINGS, null) || {};
  return { enabled: true, maxPerDay: 2, ...j };
}
export function saveShareSettings(patch) {
  const next = { ...readShareSettings(), ...(patch || {}) };
  ensureDir(LEISURE_DIR);
  writeJsonAtomic(SETTINGS, next);
  return next;
}
export function sharedTodayCount(now = Date.now()) {
  const today = new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  return load().shares.filter((x) => new Date(x.at).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }) === today).length;
}

export function canonicalUrl(bvid) { return 'https://www.bilibili.com/video/' + bvid; }

function bvidOf(url) {
  const m = /(BV[0-9A-Za-z]{10})/.exec(String(url || ''));
  return m ? m[1] : null;
}

// 只有真正读到过字幕（或画面证据）的视频才允许按"看过"来分享
export function findWatched(bvid) {
  const log = recentMedia(200);
  for (let i = log.length - 1; i >= 0; i--) {
    const r = log[i];
    if (!r || r.kind !== 'video') continue;
    if (bvidOf(r.url) !== bvid) continue;
    if (r.evidence && (r.evidence.kind === 'subtitle' || r.evidence.kind === 'frames') && (r.chars > 0 || r.evidence.cover)) return r;
  }
  return null;
}

export function recentlyShared(bvid, now = Date.now()) {
  const d = load();
  const hit = d.shares.find((s) => s.bvid === bvid);
  if (!hit) return null;
  const ageDays = (now - new Date(hit.at).getTime()) / 86400000;
  return ageDays < DEDUP_DAYS ? hit : null;
}

export function recordShare(entry) {
  const d = load();
  d.shares.push({ ...entry, at: entry.at || new Date().toISOString() });
  if (d.shares.length > 500) d.shares = d.shares.slice(-500);
  save(d);
  return entry;
}

export function shareHistory(limit = 20) {
  return load().shares.slice(-limit).reverse();
}

export function buildShareText({ note, title, bvid }) {
  const line = String(note || '').trim();
  const parts = [];
  if (line) parts.push(line);
  if (title) parts.push('《' + String(title).replace(/[\r\n]+/g, ' ').slice(0, 60) + '》');
  parts.push(canonicalUrl(bvid));
  return parts.join('\n');
}

import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { LEISURE_DIR, ensureDir, readJson, writeJsonAtomic, appendJsonl, readJsonl } from './paths.js';

const PROFILE_FILE = path.join(LEISURE_DIR, 'profile.json');
const PLAN_FILE = path.join(LEISURE_DIR, 'plan.json');
const PROGRESS_FILE = path.join(LEISURE_DIR, 'progress.json');
const NOTES_FILE = path.join(LEISURE_DIR, 'notes.jsonl');
const MEDIA_LOG = path.join(LEISURE_DIR, 'media-log.jsonl');
const SHELF_FILE = path.join(LEISURE_DIR, 'books', 'index.json');

export const DEFAULT_PROFILE = {
  enabled: true,
  paused: false,
  // 兴趣：可以随实际观看逐渐调整
  interests: {
    video: ['猫', '做饭', '书店日常', '审美设计', '冷知识'],
    novel: ['日常', '悬疑', '轻奇幻']
  },
  quota: {
    perDay: [2, 4],            // 每天随机 2~4 次
    videoSegmentsPerTime: [1, 2],
    novelCharsPerTime: [2000, 4000],
    nightExtraChance: 0.12,    // 深夜（00:30-02:30）偶尔追加一次
    maxToolCallsPerActivity: 6
  },
  backoffMs: { min: 10 * 60 * 1000, max: 180 * 60 * 1000 }
};

export function loadProfile() {
  const saved = readJson(PROFILE_FILE, null);
  if (!saved) { ensureDir(LEISURE_DIR); writeJsonAtomic(PROFILE_FILE, DEFAULT_PROFILE); return structuredClone(DEFAULT_PROFILE); }
  return {
    ...structuredClone(DEFAULT_PROFILE),
    ...saved,
    interests: { ...DEFAULT_PROFILE.interests, ...(saved.interests ?? {}) },
    quota: { ...DEFAULT_PROFILE.quota, ...(saved.quota ?? {}) }
  };
}

export function saveProfile(patch) {
  const current = loadProfile();
  const next = { ...current, ...patch };
  if (patch?.interests) next.interests = { ...current.interests, ...patch.interests };
  if (patch?.quota) next.quota = { ...current.quota, ...patch.quota };
  writeJsonAtomic(PROFILE_FILE, next);
  return next;
}

export function todayKey(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
  return fmt.format(now);
}

export function loadPlan(now = new Date()) {
  const key = todayKey(now);
  const plan = readJson(PLAN_FILE, null);
  if (plan?.date === key) return plan;
  const fresh = { date: key, slots: [], completed: [], failures: 0, nextAllowedAt: 0 };
  writeJsonAtomic(PLAN_FILE, fresh);
  return fresh;
}

export function savePlan(plan) { writeJsonAtomic(PLAN_FILE, plan); }

export function hasCompleted(plan, slotId) {
  return (plan.completed ?? []).some((c) => c.slotId === slotId);
}

export function markCompleted(plan, entry) {
  plan.completed = [...(plan.completed ?? []), entry].slice(-200);
  savePlan(plan);
}

export function loadProgress() { return readJson(PROGRESS_FILE, null); }
export function bookmark(progress,id) {
  if(!id)return null;
  if(progress?.bookId===id)return progress;
  return progress?.bookmarks?.[id] || null;
}
export function saveProgress(p) {
  const current=loadProgress();
  const bookmarks={...current?.bookmarks};
  if(current?.bookId) {
    const {bookId,chapter,charOffset,updatedAt}=current;
    bookmarks[bookId]={bookId,chapter,charOffset,updatedAt};
  }
  bookmarks[p.bookId]={...p};
  writeJsonAtomic(PROGRESS_FILE,{...p,bookmarks});
}

export function addNote(note) {
  appendJsonl(NOTES_FILE, { at: new Date().toISOString(), ...note });
}
export function recentNotes(limit = 20) { return readJsonl(NOTES_FILE).slice(-limit); }

export function addMediaRecord(record) {
  appendJsonl(MEDIA_LOG, { at: new Date().toISOString(), ...record });
}
export function recentMedia(limit = 20) { return readJsonl(MEDIA_LOG).slice(-limit); }

export function loadShelf() { return readJson(SHELF_FILE, { books: [] }); }
export function saveShelf(shelf) { writeJsonAtomic(SHELF_FILE, shelf); }

export function newId(prefix = 'b') {
  return prefix + '_' + crypto.randomBytes(6).toString('hex');
}

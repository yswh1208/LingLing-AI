import crypto from 'node:crypto';
import { todayKey, loadPlan, savePlan, hasCompleted, markCompleted, loadProfile, saveProfile } from './store.js';

function seededRandom(seedText) {
  const hash = crypto.createHash('sha256').update(seedText).digest();
  let state = hash.readUInt32LE(0) || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5; state >>>= 0;
    return state / 0x100000000;
  };
}

// 同一天用同一个种子：重启后计划不变，所以“已完成”的去重是稳定的。
export function buildDailyPlan(profile, now = new Date()) {
  const date = todayKey(now);
  const rand = seededRandom('leisure:' + date);
  const [min, max] = profile.quota.perDay;
  const count = min + Math.floor(rand() * (max - min + 1));
  const slots = [];
  // 白天与晚上：09:00 — 23:30
  const startMin = 9 * 60;
  const endMin = 23 * 60 + 30;
  const span = (endMin - startMin) / count;
  for (let i = 0; i < count; i++) {
    const jitter = Math.floor(rand() * Math.max(1, span * 0.6));
    const minutes = Math.round(startMin + span * i + jitter);
    const at = new Date(date + 'T' + String(Math.floor(minutes / 60)).padStart(2,'0') + ':' + String(minutes % 60).padStart(2,'0') + ':00+08:00');
    slots.push({ id: date + '-s' + i, at: at.getTime(), kind: rand() < 0.5 ? 'video' : 'novel' });
  }
  // 深夜偶发一次 00:30—02:30（落在“今天”的凌晨也算当天）
  if (rand() < profile.quota.nightExtraChance) {
    const minutes = 30 + Math.floor(rand() * 120);
    const at = new Date(Date.parse(date+'T00:00:00+08:00') + minutes*60000);
    slots.push({ id: date + '-n0', at: at.getTime(), kind: rand() < 0.5 ? 'video' : 'novel', night: true });
  }
  slots.sort((a, b) => a.at - b.at);
  return { date, slots, completed: [], failures: 0, nextAllowedAt: 0 };
}

export function getOrCreatePlan(profile, now = new Date()) {
  const plan = loadPlan(now);
  if (!plan.slots || !plan.slots.length) {
    const fresh = buildDailyPlan(profile, now);
    savePlan(fresh);
    return fresh;
  }
  return plan;
}

export function dueSlot(plan, now = new Date(), profile = null) {
  const t = now.getTime();
  if (profile?.paused) return { due: false, reason: '已暂停' };
  if ((plan.nextAllowedAt ?? 0) > t) {
    return { due: false, reason: '失败退避中', retryAt: plan.nextAllowedAt };
  }
  const pending = (plan.slots ?? []).filter((s) => !hasCompleted(plan, s.id));
  if (!pending.length) return { due: false, reason: '今天的配额已完成', allDone: true };
  const ready = pending.filter((s) => s.at <= t);
  if (!ready.length) return { due: false, reason: '还没到下一个时间点', nextAt: pending[0].at };
  return { due: true, slot: ready[0] };
}

export function completeSlot(plan, slot, result) {
  markCompleted(plan, { slotId: slot.id, kind: slot.kind, at: Date.now(), ok: result?.ok !== false, summary: result?.summary ?? '' });
}

export function recordFailure(profile, plan) {
  plan.failures = (plan.failures ?? 0) + 1;
  const base = profile.backoffMs.min;
  const cap = profile.backoffMs.max;
  const wait = Math.min(cap, base * Math.pow(2, Math.min(5, plan.failures - 1)));
  plan.nextAllowedAt = Date.now() + wait;
  savePlan(plan);
  return wait;
}

export function resetFailures(plan) {
  plan.failures = 0;
  plan.nextAllowedAt = 0;
  savePlan(plan);
}

export { hasCompleted, markCompleted };

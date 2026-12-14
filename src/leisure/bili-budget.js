import { withFileLock } from '../file-lock.js';
import fs from 'node:fs';
import path from 'node:path';
import { LEISURE_DIR, ensureDir } from './paths.js';

// B 站请求预算：限速 + 风控冷却，避免把 IP 刷进风控
const FILE = path.join(LEISURE_DIR, 'bili-budget.json');
const LIMITS = { perMinute: 8, perHour: 60, minGapMs: 1200 };

function read() {
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); return { calls: [], cooldownUntil: 0, ...j }; }
  catch { return { calls: [], cooldownUntil: 0 }; }
}
function write(d) { ensureDir(LEISURE_DIR); fs.writeFileSync(FILE, JSON.stringify(d, null, 2), 'utf8'); }

export function status() {
  const d = read();
  const now = Date.now();
  return {
    cooldownUntil: d.cooldownUntil || 0,
    cooling: (d.cooldownUntil || 0) > now,
    cooldownMinutesLeft: Math.max(0, Math.ceil(((d.cooldownUntil || 0) - now) / 60000)),
    callsLastMinute: d.calls.filter((t) => now - t < 60000).length,
    callsLastHour: d.calls.filter((t) => now - t < 3600000).length,
    nextAvailableAt: Math.max(now, d.cooldownUntil || 0, d.calls.filter(t=>now-t<60000).length >= LIMITS.perMinute ? Math.min(...d.calls.filter(t=>now-t<60000))+60010 : 0, d.calls.filter(t=>now-t<3600000).length >= LIMITS.perHour ? Math.min(...d.calls.filter(t=>now-t<3600000))+3600010 : 0),
    limits: LIMITS
  };
}

// 每次真正请求前调用；不满足就抛错，调用方不要重试
export function gate(who = 'bili') {
  const d = read();
  const now = Date.now();
  if ((d.cooldownUntil || 0) > now) {
    const mins = Math.ceil((d.cooldownUntil - now) / 60000);
    throw new Error('B 站风控冷却中（' + who + '），' + mins + ' 分钟后再试');
  }
  d.calls = d.calls.filter((t) => now - t < 3600000);
  const lastMinute = d.calls.filter((t) => now - t < 60000);
  if (lastMinute.length >= LIMITS.perMinute) { const e = new Error('一分钟内请求预算不足'); e.retryAt = Math.min(...lastMinute) + 60010; throw e; }
  if (d.calls.length >= LIMITS.perHour) throw new Error('这一小时 B 站请求已达上限（' + LIMITS.perHour + ' 次），稍后再来');
  const last = d.calls[d.calls.length - 1] || 0;
  write(d);
  return { waitMs: Math.max(0, LIMITS.minGapMs - (now - last)) };
}

export function markCall() {
  const d = read();
  d.calls = (d.calls || []).filter((t) => Date.now() - t < 3600000);
  d.calls.push(Date.now());
  write(d);
}

// 命中风控：进入冷却，期间一律不再请求
export function markRisk(minutes = 30, who = 'bili') {
  const d = read();
  d.cooldownUntil = Date.now() + minutes * 60000;
  d.lastRisk = { at: new Date().toISOString(), who, minutes };
  write(d);
  return d.cooldownUntil;
}

export async function politeDelay(who) {
  while (true) {
    let waitMs;
    try {
      waitMs = await withFileLock(FILE + '.lock', () => {
        const g = gate(who);
        if (g.waitMs > 0) return g.waitMs;
        markCall(); return 0;
      });
    } catch (e) {
      if (!e.retryAt || e.retryAt - Date.now() > 61000) throw e;
      waitMs = Math.max(1, e.retryAt - Date.now());
    }
    if (!waitMs) return;
    await new Promise(r => setTimeout(r, waitMs));
  }
}

// 每日按工具统计：真实请求与缓存命中分开记账，方便核对“预算花在哪、有没有重复请求”。
function bumpStat(d, bucket, key, n = 1) {
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  if (d.statsDay !== day) { d.statsDay = day; d.byTool = {}; d.cacheHits = {}; }
  d[bucket] = d[bucket] || {};
  d[bucket][key] = (d[bucket][key] || 0) + n;
}
export function recordCacheHit(tool) {
  const d = read();
  bumpStat(d, 'cacheHits', tool || 'unknown');
  write(d);
}
export function detail() {
  const d = read(), now = Date.now();
  return {
    day: d.statsDay || null,
    byTool: d.byTool || {},
    cacheHits: d.cacheHits || {},
    callsLastMinute: (d.calls || []).filter((t) => now - t < 60000).length,
    callsLastHour: (d.calls || []).filter((t) => now - t < 3600000).length,
    limits: LIMITS
  };
}

// Plugin SDK calls contain metadata/signing requests: reserve conservatively per operation.
export async function reservePluginRead(cost=4, tool='unknown') {
 return withFileLock(FILE+'.lock',()=>{
  const d=read(),now=Date.now();
  const hour=d.calls.filter(t=>now-t<3600000).sort((a,b)=>a-b);
  const minute=hour.filter(t=>now-t<60000);
  let retryAt=Math.max(now,d.cooldownUntil||0);
  if(hour.length+cost>LIMITS.perHour)retryAt=Math.max(retryAt,hour[hour.length+cost-LIMITS.perHour-1]+3600010);
  if(minute.length+cost>LIMITS.perMinute)retryAt=Math.max(retryAt,minute[minute.length+cost-LIMITS.perMinute-1]+60010);
  if(retryAt>now){const e=new Error('插件读取预算等待');e.code='BILI_BUDGET';e.retryAt=retryAt;throw e;}
  d.calls=[...hour,...Array(cost).fill(now)];bumpStat(d,'byTool',tool,cost);write(d);return true;
 });
}

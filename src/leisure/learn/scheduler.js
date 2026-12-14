import { browseBatch,processVideo, pickNextVideo, learnStatus } from './pipeline.js';
import { todaySummary, listFailures, pendingRetries } from './store.js';
import { loadProfile } from '../store.js';
import { status as budgetStatus } from '../bili-budget.js';

// 分批执行：每批 batch 个视频，批间按预算剩余量等待；预算不足就等，不硬撞上限
export function createLearnScheduler(opts) {
  const o = opts || {};
  const target = o.target || 20;
  const batch = o.batch || 3;
  const tickMs = o.tickMs || 60000;
  const onEvent = o.onEvent || function () {};
  const role = o.role || 'lingling';
  let timer = null;
  let running = false, deferred=null;
  let waitUntil = 0;

  async function runBatch() {
    const profile = loadProfile();
    if (!profile.enabled || profile.paused) return;
    const sum = todaySummary();
    if(sum.videosUnderstood>=target){
      if(role==='lingling'&&!running&&Date.now()>=waitUntil&&!budgetStatus().cooling){
        waitUntil=Date.now()+15*60000;
        await browseBatch();
      }
      return;
    }
    const budget = budgetStatus();
    if (budget.cooling) { onEvent({ type: 'cooldown', minutes: budget.cooldownMinutesLeft }); return; }
    if (Date.now() < waitUntil) return;
    if (running) return;
    running = true;
    let done = 0, completed = 0;
    try {
      while (done < batch) {
        if(Date.now()<waitUntil)break;
        const s0 = todaySummary();
        if (s0.videosUnderstood >= target) break;
        const b = budgetStatus();
        if (b.cooling) { onEvent({ type: 'cooldown', minutes: b.cooldownMinutesLeft }); break; }
        if (b.callsLastMinute >= b.limits.perMinute || b.callsLastHour >= b.limits.perHour) {
          onEvent({ type: 'budget_wait', minute: b.callsLastMinute, hour: b.callsLastHour });
          waitUntil = b.nextAvailableAt || Date.now() + 60000;
          break;
        }
        const retry = pendingRetries().find(f => f.due);
        const next = deferred || (retry ? { bvid: retry.bvid, attempts: (retry.attempts || 1) + 1 } : await pickNextVideo(role));
        if (!next) {
          onEvent({ type: 'no_candidates' });
          // 没有候选时不要每 60 秒空转：推迟 10 分钟再试，避免日志刷屏和无意义的缓存命中。
          waitUntil = Date.now() + 10 * 60000;
          break;
        }
        onEvent({ type: 'start', bvid: next.bvid, title: next.title, pool: next.pool });
        const card = await processVideo(next.bvid, { pool: next.pool, author:next.author, keyword: next.keyword, attempts: next.attempts, role });
        deferred=card.status==='waiting'?next:null;
        done++;
        if (card.status === 'saved') { completed++; onEvent({ type: 'saved', bvid: card.bvid, adopt: !!(card.card && card.card.adopt), kind: card.card && card.card.kind }); }
        else if(card.status==='waiting'){waitUntil=card.retryAt||Date.now()+60000;onEvent({type:'waiting',bvid:card.bvid,retryAt:waitUntil});break;}
        else if(card.status==='skipped')onEvent({type:'skipped',bvid:card.bvid,reason:card.failReason});
        else onEvent({ type: 'failed', bvid: card.bvid, reason: card.failReason });
      }
    } catch (e) {
      onEvent({ type: 'error', reason: String((e && e.message) || e).slice(0, 120) });
    } finally { running = false; if(completed) waitUntil = Math.max(waitUntil, Date.now() + 15 * 60000); else if(done) waitUntil = Math.max(waitUntil, Date.now() + 60000); }
  }

  return {
    start() { if (timer) return; timer = setInterval(() => { runBatch().catch(() => {}); }, tickMs); if (timer.unref) timer.unref(); runBatch().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    step: runBatch,
    status() { return learnStatus(); },
    failures() { return listFailures({}); }
  };
}

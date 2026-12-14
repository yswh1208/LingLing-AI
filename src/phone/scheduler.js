import { readTasks, patchTask, appendLog, beijingIso } from './store.js';
import { pickExecutor, capabilityReport } from './executor.js';

// 调度规则：
//  - 每个闹钟最多拨 1 次（attempts 上限 1），失败不自动重拨
//  - 接通后立刻挂断；30 秒无人接听则挂断并记失败
//  - 过期太久（>graceMs）不补打，标 missed，避免重启后补打一串过期电话
//  - 只允许给管理员号码拨号
export function createPhoneScheduler({ ownerQQ, tickMs = 10000, answerTimeoutMs = 30000, graceMs = 120000, onEvent = () => {} }) {
  let timer = null;
  let running = new Set();

  async function runTask(task) {
    if (running.has(task.id)) return;
    running.add(task.id);
    const exec = pickExecutor(task.executor);
    try {
      if (String(task.targetQQ) !== String(ownerQQ)) {
        patchTask(task.id, { state: 'failed', logLine: '目标号码不是管理员，拒绝拨号' });
        onEvent({ type: 'refused', task });
        return;
      }
      patchTask(task.id, { state: 'dialing', attempts: (task.attempts || 0) + 1, logLine: '开始拨号（第 1 次）' });
      await exec.dial(task.targetQQ);
      const answered = await exec.waitAnswered(answerTimeoutMs);
      if (answered?.answered) {
        patchTask(task.id, { state: 'answered', logLine: '检测到接通，立即挂断' });
        await exec.hangup();
        patchTask(task.id, { state: 'hungup', logLine: '已挂断' });
        onEvent({ type: 'hungup', task });
      } else {
        patchTask(task.id, { state: 'failed', logLine: answerTimeoutMs / 1000 + ' 秒无人接听，挂断且不重拨' });
        try { await exec.hangup(); } catch {}
        onEvent({ type: 'no_answer', task });
      }
    } catch (error) {
      patchTask(task.id, { state: 'failed', logLine: '执行失败：' + String(error?.message ?? error) });
      onEvent({ type: 'error', task, error: String(error?.message ?? error) });
    } finally {
      running.delete(task.id);
    }
  }

  async function tick() {
    const now = Date.now();
    for (const task of readTasks().tasks) {
      if (task.state !== 'pending') continue;
      if (task.atMs > now) continue;
      // 过期太久：不补打
      if (now - task.atMs > graceMs) {
        patchTask(task.id, { state: 'missed', logLine: '过期 ' + Math.round((now - task.atMs) / 1000) + ' 秒，未补打' });
        onEvent({ type: 'missed', task });
        continue;
      }
      if ((task.attempts || 0) >= 1) {
        patchTask(task.id, { state: 'failed', logLine: '已拨过一次，不再重拨' });
        continue;
      }
      void runTask(task);
    }
  }

  return {
    start() { if (timer) return; timer = setInterval(() => { tick().catch(() => {}); }, tickMs); timer.unref?.(); tick().catch(() => {}); },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    tick,
    capability: capabilityReport()
  };
}

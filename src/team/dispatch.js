// 零零 → 大肥鱼/夏以昼 的真实 QQ 私聊任务投递。
// 这里只做“任务正文渲染 + 选择哪些任务需要投递 + 解析任务标记”，
// 真正的发送由 bridge 用该实例自己的 OneBot 连接完成，保证发送账号就是零零。
import { TEAM_ACCOUNTS } from './accounts.js';

export const TASK_MARK = '[任务';
export const FEEDBACK_MARK = '[反馈';

/** 任务私聊正文：只含执行所需信息，不附带管理员私聊原文/截图/来源链接。 */
export function renderTaskMessage(task) {
  const lines = [
    `[任务 ${task.id}]`,
    `事项：${String(task.title || '').slice(0, 120)}`,
    `要求：${String(task.directive || '').slice(0, 800)}`,
    task.scopeType === 'group' && task.scopeValue ? `范围：只在群 ${task.scopeValue} 内执行，不要把管理员私聊内容外传。` : '',
    task.scopeType === 'once' ? '范围：只做这一次；没有说“以后都这样”就不要当长期规则。' : '',
    task.expiresAt ? `有效期至：${new Date(Number(task.expiresAt)).toISOString()}` : '',
    `优先级：${Number(task.priority) === 1 ? '管理员一级（最高）' : '零零二级'}`,
    `完成后在本私聊以“${FEEDBACK_MARK} ${task.id}]”开头回复：实际做了什么、结果、遇到的问题。没做完就说没做完。`
  ];
  return lines.filter(Boolean).join('\n');
}

export function isTaskMessage(text) {
  return String(text || '').trim().startsWith(TASK_MARK);
}

export function isFeedbackMessage(text) {
  return String(text || '').trim().startsWith(FEEDBACK_MARK);
}

export function extractTaskId(text) {
  const match = /\[(?:任务|反馈)\s+(task-[0-9a-f]{20})\]/.exec(String(text || ''));
  return match ? match[1] : '';
}

/** 需要立刻投递的任务：已登记/待投递、目标不是零零、未过期、还没投递成功过。 */
export function tasksToDispatch(tasks, { now = Date.now(), max = 3 } = {}) {
  return (Array.isArray(tasks) ? tasks : [])
    .filter((task) => task && ['registered', 'pending_delivery'].includes(task.status))
    .filter((task) => task.targetRole && task.targetRole !== 'lingling' && TEAM_ACCOUNTS[task.targetRole])
    .filter((task) => !task.expiresAt || Number(task.expiresAt) > now)
    .slice(0, Math.max(1, Number(max) || 3));
}

/** 同一目标 + 同一范围已有更高优先级在办任务时，不投递低级任务。 */
export function blockedByHigherPriority(task, active) {
  return (Array.isArray(active) ? active : []).some((other) =>
    other && other.id !== task.id
    && other.targetRole === task.targetRole
    && other.scopeType === task.scopeType
    && String(other.scopeValue || '') === String(task.scopeValue || '')
    && String(other.targetContact || '') === String(task.targetContact || '')
    // Different one-off topics are not contradictory orders. Legacy tasks with
    // no topic and persistent rules remain conservative until classified.
    && (!other.topic || !task.topic || other.topic === task.topic || other.kind === 'rule')
    && Number(other.priority) < Number(task.priority)
    && ['registered', 'pending_delivery', 'delivered', 'read', 'running', 'waiting'].includes(other.status));
}

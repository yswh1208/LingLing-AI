/**
 * 生图任务存储（本地补丁 2026-11-01）
 *
 * 任务身份：角色 + 会话 + 来源消息 + 动作 + 同一请求里的图片序号。
 * 生成状态与 QQ 投递状态分开记录，避免“图生成了但没发送”或“重复发送”。
 *
 * 兼容旧 photoGenerationReceipts：旧记录只有 status/imageId/messageId，
 * 读取时迁移为 action=image、imageIndex=0 的任务，不丢历史。
 */
import crypto from 'node:crypto';

const GENERATION_STATUS = new Set(['running', 'ready', 'failed', 'uncertain']);
const DELIVERY_STATUS = new Set(['pending', 'sending', 'sent', 'uncertain', 'failed']);
const MAX_TASKS = 300;

function text(value, max = 600) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

export function photoTaskId({ persona, key, sourceMessageId, action = 'image', imageIndex = 0 } = {}) {
  const raw = [persona, key, sourceMessageId, action, Number(imageIndex) || 0].join('\u0001');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

export function photoParamsHash(params = {}) {
  const clean = {};
  for (const name of ['scene', 'composition', 'caption', 'userRequested', 'referenceIds', 'style']) {
    const value = params[name];
    if (value === undefined || value === null) continue;
    clean[name] = Array.isArray(value) ? value.map((item) => String(item)).slice(0, 20) : value;
  }
  return crypto.createHash('sha256').update(JSON.stringify(clean)).digest('hex').slice(0, 32);
}

export function newPhotoTask({ persona, key, sourceMessageId, action = 'image', imageIndex = 0, paramsHash = '', scene = '', composition = '' }) {
  const id = photoTaskId({ persona, key, sourceMessageId, action, imageIndex });
  const now = Date.now();
  return {
    id,
    persona,
    key,
    sourceMessageId: String(sourceMessageId),
    action,
    imageIndex: Number(imageIndex) || 0,
    paramsHash,
    scene: text(scene, 800),
    composition: text(composition, 40),
    generation: { status: 'running', at: now, imageId: '', code: '', error: '' },
    delivery: { status: 'pending', at: now, messageId: '', code: '', error: '' },
    at: now,
    updatedAt: now,
  };
}

export function taskStatus(task) {
  if (!task) return 'new';
  if (task.delivery?.status === 'sent') return 'sent';
  if (task.delivery?.status === 'sending') return 'delivery-sending';
  if (task.delivery?.status === 'uncertain') return 'delivery-uncertain';
  if (task.delivery?.status === 'failed') return 'delivery-failed';
  if (task.generation?.status === 'running') return 'running';
  if (task.generation?.status === 'ready') return 'ready';
  if (task.generation?.status === 'failed') return 'failed';
  if (task.generation?.status === 'uncertain') return 'uncertain';
  return 'new';
}

/** 给模型的 HTTP 返回：running/ready/sent 都可恢复，不再一律 409。 */
export function taskResponse(task) {
  const status = taskStatus(task);
  const base = {
    ok: status === 'sent' || status === 'ready' || status === 'running',
    status,
    taskId: task.id,
    action: task.action,
    imageIndex: task.imageIndex,
  };
  if (status === 'sent') {
    return { ...base, deduplicated: true, imageId: task.generation?.imageId || '', messageId: task.delivery?.messageId || '' };
  }
  if (status === 'running') {
    return { ...base, retryAfterMs: 3000, message: '这条图片请求正在生成，任务已存在；稍后查询或等待，不要重复生成。' };
  }
  if (status === 'ready') {
    return { ...base, imageId: task.generation?.imageId || '', message: '图片已生成、尚未确认发送；可以继续走投递核对。' };
  }
  if (status === 'delivery-sending' || status === 'delivery-uncertain') {
    return { ...base, ok: false, retryable: false, code: task.delivery?.code || 'PHOTO_DELIVERY_UNCERTAIN', error: task.delivery?.error || '图片发送结果待核对，不要自动重发。' };
  }
  if (status === 'delivery-failed') {
    return { ...base, ok: false, retryable: true, code: task.delivery?.code || 'PHOTO_SEND_FAILED', error: task.delivery?.error || '上次投递明确失败，可核对后用同一任务重试投递。' };
  }
  if (status === 'failed') {
    return { ...base, ok: false, retryable: true, code: task.generation?.code || 'GENERATION_FAILED', error: task.generation?.error || '生成失败，可按新请求重试。' };
  }
  if (status === 'uncertain') {
    return { ...base, ok: false, retryable: false, code: task.generation?.code || 'GENERATION_UNCERTAIN', error: task.generation?.error || '生成结果未知，先核对相册，不自动重新计费。' };
  }
  return base;
}

export function photoTasks(value, { recoverInterrupted = false } = {}) {
  const out = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, row] of Object.entries(value).slice(-MAX_TASKS)) {
    if (!/^[a-f0-9]{32}$/.test(id) || !row || typeof row !== 'object') continue;
    const generationStatus = GENERATION_STATUS.has(row.generation?.status) ? row.generation.status : 'failed';
    const deliveryStatus = DELIVERY_STATUS.has(row.delivery?.status) ? row.delivery.status : 'pending';
    const task = {
      id,
      persona: text(row.persona, 20),
      key: text(row.key, 80),
      sourceMessageId: text(row.sourceMessageId, 120),
      action: text(row.action, 20) || 'image',
      imageIndex: Number(row.imageIndex) || 0,
      paramsHash: text(row.paramsHash, 64),
      scene: text(row.scene, 800),
      composition: text(row.composition, 40),
      generation: {
        status: generationStatus,
        at: Number(row.generation?.at) || 0,
        imageId: text(row.generation?.imageId, 200),
        code: text(row.generation?.code, 60),
        error: text(row.generation?.error, 600),
      },
      delivery: {
        status: deliveryStatus,
        at: Number(row.delivery?.at) || 0,
        messageId: text(row.delivery?.messageId, 120),
        code: text(row.delivery?.code, 60),
        error: text(row.delivery?.error, 600),
      },
      at: Number(row.at) || 0,
      updatedAt: Number(row.updatedAt) || 0,
    };
    if (recoverInterrupted && task.generation.status === 'running') {
      task.generation.status = 'failed';
      task.generation.code = 'GENERATION_INTERRUPTED';
      task.generation.error = '生成期间服务重启；先核对相册，不自动重新计费。';
    }
    if (recoverInterrupted && task.delivery.status === 'sending') {
      task.delivery.status = 'uncertain';
      task.delivery.code = 'PHOTO_DELIVERY_UNCERTAIN';
      task.delivery.error = '发送期间服务重启；先核对 QQ 记录，不自动重发。';
    }
    out[id] = task;
  }
  return out;
}

/** 只持久化已知字段，限制大小。 */
export function photoTasksForSave(value) {
  return photoTasks(value, { recoverInterrupted: false });
}

/** 旧 photoGenerationReceipts -> 任务；用于兼容已有状态。 */
export function migrateLegacyReceipts(receipts, { persona, key } = {}) {
  const out = Object.create(null);
  if (!receipts || typeof receipts !== 'object') return out;
  for (const [sourceMessageId, row] of Object.entries(receipts).slice(-MAX_TASKS)) {
    if (!row || !GENERATION_STATUS.has(row.status) && !DELIVERY_STATUS.has(row.status)) continue;
    const now = Number(row.at) || Date.now();
    const task = newPhotoTask({ persona, key, sourceMessageId, action: 'image', imageIndex: 0, paramsHash: '' });
    task.at = now;
    task.updatedAt = now;
    if (row.status === 'sent') {
      task.generation = { status: 'ready', at: now, imageId: text(row.imageId, 200), code: '', error: '' };
      task.delivery = { status: 'sent', at: now, messageId: text(row.messageId, 120), code: '', error: '' };
    } else if (row.status === 'ready') {
      task.generation = { status: 'ready', at: now, imageId: text(row.imageId, 200), code: '', error: '' };
      task.delivery = { status: 'pending', at: now, messageId: '', code: '', error: '' };
    } else if (row.status === 'running') {
      task.generation = { status: 'failed', at: now, imageId: '', code: 'GENERATION_INTERRUPTED', error: '旧回执没有任务身份，重启后先核对相册，不自动重发。' };
    } else if (row.status === 'sending' || row.status === 'uncertain') {
      task.generation = { status: 'ready', at: now, imageId: text(row.imageId, 200), code: '', error: '' };
      task.delivery = { status: 'uncertain', at: now, messageId: text(row.messageId, 120), code: 'PHOTO_DELIVERY_UNCERTAIN', error: '旧回执发送结果待核对，不自动重发。' };
    } else {
      task.generation = { status: 'failed', at: now, imageId: '', code: text(row.code, 60), error: text(row.error, 600) };
    }
    out[task.id] = task;
  }
  return out;
}

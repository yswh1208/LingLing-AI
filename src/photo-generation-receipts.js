// Persist only bounded, known receipt fields; never persist transient locks or credentials.
const STATUSES = new Set(['running', 'ready', 'failed', 'sending', 'sent', 'uncertain']);
export function photoGenerationReceipts(value, { recoverInterrupted = false } = {}) {
  const out = Object.create(null);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, row] of Object.entries(value).slice(-100)) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(id) || !row || !STATUSES.has(row.status)) continue;
    const clean = { status: row.status, at: Number(row.at) || 0 };
    for (const field of ['imageId', 'messageId', 'candidateId', 'code', 'error']) {
      if (row[field] !== undefined && row[field] !== null) clean[field] = String(row[field]).slice(0, 600);
    }
    if (recoverInterrupted && clean.status === 'running') {
      clean.status = 'failed';
      clean.code = 'GENERATION_INTERRUPTED';
      clean.error = '生成期间服务重启；先核对相册，不自动重新计费';
    } else if (recoverInterrupted && clean.status === 'sending') {
      clean.status = 'uncertain';
      clean.code = 'PHOTO_DELIVERY_UNCERTAIN';
    }
    out[id] = clean;
  }
  return out;
}

import fs from 'node:fs';
import path from 'node:path';

function readJsonBody(req, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    const timer = setTimeout(() => reject(new Error('请求体读取超时')), 30000);
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        clearTimeout(timer);
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (error) { reject(new Error('JSON 解析失败：' + error.message)); }
    });
    req.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

function appendAdminLog(root, entry) {
  try {
    const dir = path.join(root, 'state', 'diary');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'admin-actions.jsonl'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', 'utf8');
  } catch { /* 审计日志失败不影响纠正本身 */ }
}

// 管理端接口：控制台令牌已在 bridge 的 startConsoleServer 统一校验。
// 普通好友的 MCP 调用没有控制台令牌，无法访问这里的任何账号。
export async function handleDiaryConsole(req, res, url, helpers = {}) {
  const { sendJson } = helpers;
  const diary = helpers.diary;
  const root = helpers.root;
  const p = url.pathname;
  if (!p.startsWith('/api/diary')) return false;
  if (!diary || typeof diary.view !== 'function') {
    sendJson({ ok: false, error: '日记模块尚未加载' }, 503);
    return true;
  }
  try {
    if (req.method === 'GET' && p === '/api/diary/status') {
      sendJson(diary.status());
      return true;
    }
    if (req.method === 'GET' && p === '/api/diary/accounts') {
      sendJson({ ok: true, accounts: diary.accounts(), status: diary.status() });
      return true;
    }
    if (req.method === 'GET' && p === '/api/diary/view') {
      const account = String(url.searchParams.get('account') || '').trim();
      if (!account) { sendJson({ ok: false, error: '缺少 account' }, 400); return true; }
      sendJson(diary.view(account, { date: String(url.searchParams.get('date') || '').trim() }));
      return true;
    }
    if (req.method === 'GET' && p === '/api/diary/search') {
      const account = String(url.searchParams.get('account') || '').trim();
      const query = String(url.searchParams.get('q') || '').trim();
      if (!account) { sendJson({ ok: false, error: '缺少 account' }, 400); return true; }
      sendJson(diary.search(account, query, 8, { includeHistory: true }));
      return true;
    }
    if (req.method === 'POST' && p === '/api/diary/summarize') {
      const body = await readJsonBody(req);
      const account = String(body.account || '').trim();
      if (!account) { sendJson({ ok: false, error: '缺少 account' }, 400); return true; }
      const result = await diary.summarizeNow(account, { reason: 'admin', force: true });
      appendAdminLog(root, { action: 'summarize', account, ok: result?.ok !== false });
      sendJson(result, result?.ok === false ? 400 : 200);
      return true;
    }
    if (req.method === 'POST' && p === '/api/diary/correct') {
      const body = await readJsonBody(req);
      const account = String(body.account || '').trim();
      const id = String(body.id || '').trim();
      if (!account || !id) { sendJson({ ok: false, error: '缺少 account 或 id' }, 400); return true; }
      const result = diary.correct(account, { id, patch: body.patch || {}, note: String(body.note || '') });
      if (result.ok) appendAdminLog(root, { action: 'correct', account, id, note: String(body.note || '').slice(0, 200) });
      sendJson(result, result.ok ? 200 : 400);
      return true;
    }
    if (req.method === 'POST' && p === '/api/diary/delete') {
      const body = await readJsonBody(req);
      const account = String(body.account || '').trim();
      const id = String(body.id || '').trim();
      if (!account || !id) { sendJson({ ok: false, error: '缺少 account 或 id' }, 400); return true; }
      const result = diary.deleteEntry(account, { id, note: String(body.note || '') });
      if (result.ok) appendAdminLog(root, { action: 'delete', account, id, note: String(body.note || '').slice(0, 200) });
      sendJson(result, result.ok ? 200 : 400);
      return true;
    }
    sendJson({ ok: false, error: '未知日记接口：' + p }, 404);
    return true;
  } catch (error) {
    sendJson({ ok: false, error: String(error?.message ?? error) }, 500);
    return true;
  }
}

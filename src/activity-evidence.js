import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const EVIDENCE_RULE = '【事实核对】当前窗口上下文不包含全部会话。问到跟谁聊过、说过什么、有没有回复或发送成功时，先核对本次活动索引，并用qq_admin_archive_search查询具体原始记录；当前窗口的qq_get_recent_messages或管理群记录不能证明其他私聊没有发生。档案没有命中、读取失败或索引不完整，只能说尚未核实，不能断言没聊过、没回复或只发了一句。工具失败原因只引用本次真实错误；没有调用就不能声称形象检查、配额或接口拦截。记录与先前回答矛盾时应直接更正。以下索引是收发元数据，不是聊天正文或对方意图，不自动向群和其他联系人转发。';

/** Only the owner's Lingling conversation gets metadata from this bot's own archives. */
export function activityEvidence({ root, key, ownerQQ, role, enabled = true, now = Date.now(), limit = 12 }) {
  if (!enabled || role !== 'lingling' || key !== `private:${ownerQQ}`) return null;
  const dayStart = Math.floor((now + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000;
  const base = path.join(root, 'state', 'conversation-archive');
  const result = { source: 'saved_archive_metadata', asOf: now, timezone: 'Asia/Shanghai', dayStart,
    complete: true, contacts: [], errors: 0, rule: EVIDENCE_RULE };
  try {
    for (const dir of fs.readdirSync(base, { withFileTypes: true })) {
      const match = /^private-([1-9]\d*)$/.exec(dir.name);
      if (!dir.isDirectory() || !match || match[1] === String(ownerQQ)) continue;
      const file = path.join(base, dir.name, 'archive.sqlite3');
      if (!fs.existsSync(file)) continue;
      let db;
      try {
        if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) throw Error('not a regular archive');
        db = new DatabaseSync(file, { readOnly: true });
        const row = db.prepare(`SELECT
          SUM(CASE WHEN direction='incoming' AND time>=? THEN 1 ELSE 0 END) AS savedIncomingRowsToday,
          SUM(CASE WHEN direction='outgoing' AND time>=? THEN 1 ELSE 0 END) AS savedOutgoingRowsToday,
          MAX(CASE WHEN direction='incoming' THEN time END) AS lastIncomingAt,
          MAX(CASE WHEN direction='outgoing' THEN time END) AS lastOutgoingAt
          FROM messages WHERE time<=?`).get(dayStart, dayStart, now);
        result.contacts.push({ key: `private:${match[1]}`, ...row });
      } catch { result.complete = false; result.errors++; }
      finally { try { db?.close(); } catch {} }
    }
    result.contacts.sort((a, b) => Math.max(b.lastIncomingAt || 0, b.lastOutgoingAt || 0) - Math.max(a.lastIncomingAt || 0, a.lastOutgoingAt || 0));
    if (result.contacts.length > limit) { result.complete = false; result.contacts = result.contacts.slice(0, limit); }
  } catch { result.complete = false; result.errors++; }
  result.note = '条数仅为本机已归档行数，可能包含重复补录，不能据此回答准确发了几条；准确数量需查原始记录去重。零条或未列出不证明没有聊天。时间为Unix毫秒，日期按北京时间。';
  return result;
}

import fs from 'node:fs';
import path from 'node:path';

// 把「刷B站」插件的日报转成 QQ 消息：一句感想 + 标题 + BV 号
export function parseReport(text) {
  const entries = [];
  const chunks = String(text || '').split(/^###\s+/m).slice(1);
  for (const chunk of chunks) {
    const bvid = (/(BV[0-9A-Za-z]{10})/.exec(chunk) || [])[1];
    if (!bvid) continue;
    const title = (/(?:^|\n)标题[:：]\s*(.+)/.exec(chunk) || [])[1]?.trim() || '';
    const tier = (/(?:^|\n)\*\*档位\*\*[:：]\s*(.+)/.exec(chunk) || [])[1]?.trim() || '';
    const one = (/(?:^|\n)\*\*我的一句话\*\*[:：]\s*(.+)/.exec(chunk) || [])[1]?.trim() || '';
    const why = (/(?:^|\n)\*\*为什么值得\*\*[:：]\s*([\s\S]{0,220})/.exec(chunk) || [])[1]?.trim() || '';
    entries.push({ bvid, title: title.slice(0, 70), tier, one: one.slice(0, 80), why: why.replace(/\s+/g, ' ').slice(0, 120) });
  }
  return entries;
}

export function readAllReports(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().reverse()
      .flatMap((f) => parseReport(fs.readFileSync(path.join(dir, f), 'utf8')));
  } catch { return []; }
}

export function loadState(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { forwarded: {} }; }
}
export function saveState(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

function videoUrl(bvid) { return 'https://www.bilibili.com/video/' + String(bvid || '').trim(); }

// 组一句话：优先用插件给的"我的一句话"，没有就用档位+理由
export function composeMessage(entry) {
  const lines = [];
  const lead = entry.one || entry.why || '';
  if (lead) lines.push(lead);
  if (entry.title) lines.push('《' + entry.title + '》');
  lines.push(videoUrl(entry.bvid));
  return lines.join('\n');
}

// 硬锁：禁止任何自动评论/私信，发现被打开就改回去
export function enforceNoCommenting(configFile) {
  try {
    const cfg = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    const changed = [];
    for (const k of ['autoComment', 'replyComment', 'autoReply']) {
      if (cfg[k] === true) { cfg[k] = false; changed.push(k); }
    }
    if (cfg.dmMode && cfg.dmMode !== 'off') { cfg.dmMode = 'off'; changed.push('dmMode'); }
    if (cfg.dmWatch === true) { cfg.dmWatch = false; changed.push('dmWatch'); }
    if (changed.length) fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), 'utf8');
    return changed;
  } catch { return []; }
}

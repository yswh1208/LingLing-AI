/**
 * 分角色日程 / 穿搭适配（本地 v1，2026-11-01）
 *
 * 数据：state/schedule/<role>/days/YYYY-MM-DD.json
 *   { date, items: [{start:'HH:MM', end:'HH:MM', activity, location, detail, outfit, outfitNote, scene, situation}], changes: [] }
 *
 * 设计约束：
 *   - 三人分目录，不共用默认人格/日程；
 *   - 不启动全局定时器，不抢 daily-life.js / dsh-daily-schedule 的调度；
 *   - 只在被调用时读写；日程不存在返回 null，不阻止生图；
 *   - 明确的本次生图要求优先，没有指定穿搭时才用当前日程的 outfit。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const ROLES = new Set(['lingling', 'feiyu', 'xiayizhou']);
export function scheduleRoot(root, role) {
  if (!ROLES.has(role)) throw new Error('未知角色');
  return path.join(root, 'state', 'schedule', role);
}
function dayFile(root, role, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) throw new Error('日期格式必须是 YYYY-MM-DD');
  return path.join(scheduleRoot(root, role), 'days', `${date}.json`);
}
export function todayKey(now = Date.now()) {
  return new Date(Number(now) + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
export function addDays(date, delta) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}
function nowMinutes(now = Date.now()) {
  const d = new Date(Number(now) + 8 * 3600 * 1000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}
export function parseClock(value) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}
function clock(minutes) {
  const m = Math.max(0, Math.min(1440, Math.round(minutes)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, file);
}
export function readDay(root, role, date) {
  const data = readJson(dayFile(root, role, date), null);
  return data && Array.isArray(data.items) ? data : null;
}
function cleanItem(item) {
  const start = parseClock(item.start), end = parseClock(item.end);
  if (start === null || end === null || end <= start) throw new Error('时间区间无效（end 必须大于 start，24:00 用 end=24:00）');
  return {
    start: clock(start),
    end: clock(end),
    activity: String(item.activity || '').slice(0, 80),
    location: String(item.location || '').slice(0, 80),
    detail: String(item.detail || '').slice(0, 300),
    outfit: String(item.outfit || '').slice(0, 80),
    outfitNote: String(item.outfitNote || item.outfit_note || '').slice(0, 200),
    scene: String(item.scene || '').slice(0, 80),
    situation: String(item.situation || '').slice(0, 80),
  };
}
export function adjust(root, role, change = {}) {
  const day = change.day === 'tomorrow' ? addDays(todayKey(), 1) : change.day === 'today' || !change.day ? todayKey() : String(change.day);
  const next = cleanItem(change);
  const current = readDay(root, role, day) || { date: day, items: [], changes: [] };
  const start = parseClock(next.start), end = parseClock(next.end);
  const kept = [];
  for (const item of current.items) {
    const is = parseClock(item.start), ie = parseClock(item.end);
    if (is === null || ie === null || ie <= start || is >= end) { kept.push(item); continue; }
    if (is < start) kept.push({ ...item, end: clock(start) });
    if (ie > end) kept.push({ ...item, start: clock(end) });
  }
  kept.push(next);
  kept.sort((a, b) => parseClock(a.start) - parseClock(b.start));
  const note = `${next.start}–${next.end} ${next.activity}${change.reason ? '：' + String(change.reason).slice(0, 80) : ''}`;
  const data = {
    date: day,
    sourceKind: 'roleplay_fiction',
    status: 'planned',
    items: kept,
    changes: [...(Array.isArray(current.changes) ? current.changes : []), { at: new Date().toISOString(), by: 'tool', note }].slice(-30),
  };
  writeJson(dayFile(root, role, day), data);
  return data;
}
export function view(root, role, day = 'today') {
  const date = day === 'tomorrow' ? addDays(todayKey(), 1) : day === 'yesterday' ? addDays(todayKey(), -1) : day === 'today' || !day ? todayKey() : String(day);
  const data = readDay(root, role, date);
  if (!data || !data.items.length) return { date, ok: true, text: '这一天没有日程。', items: [] };
  const lines = data.items.map((item) => `${item.start}–${item.end} ${item.activity}${item.location ? ' @' + item.location : ''}${item.outfit || item.outfitNote ? '｜穿着：' + [item.outfit, item.outfitNote].filter(Boolean).join(' / ') : ''}${item.scene ? '｜场景：' + item.scene : ''}${item.detail ? '｜' + item.detail : ''}`);
  return { date, ok: true, text: `${date}\n` + lines.join('\n'), items: data.items };
}
export function current(root, role, now = Date.now()) {
  const data = readDay(root, role, todayKey(now));
  if (!data) return null;
  const minutes = nowMinutes(now);
  return data.items.find((item) => {
    const start = parseClock(item.start), end = parseClock(item.end);
    return start !== null && end !== null && minutes >= start && minutes < end;
  }) || null;
}
export function outfitHint(root, role, now = Date.now()) {
  const item = current(root, role, now);
  if (!item) return '';
  const outfit = [item.outfit, item.outfitNote].filter(Boolean).join(' / ');
  return outfit ? `当前日程「${item.activity}」，穿着：${outfit}` : '';
}
export function toggleSession(root, role, sessionId, on) {
  const file = path.join(scheduleRoot(root, role), 'sessions.json');
  const data = readJson(file, {}) || {};
  if (on === 'auto') delete data[String(sessionId)];
  else data[String(sessionId)] = on === true;
  writeJson(file, data);
  return data;
}

// 联系人的临时日程只影响当前会话，不进入其他联系人的上下文。
export function scopedRoot(root, key) {
  return path.join(root, 'state', 'schedule-scopes', createHash('sha256').update(String(key)).digest('hex').slice(0, 24));
}
export function sessionEnabled(root, role, key) {
  return readJson(path.join(scheduleRoot(root, role), 'sessions.json'), {})?.[key] === true;
}
export function applyLifeCommand(root, role, key, messages) {
  const msg = [...(messages || [])].reverse().find(m => m && !m.isSelf);
  if (!msg || msg.hasForward || !Number.isFinite(Number(msg.time)) || Date.now()-Number(msg.time)>600000 || Number(msg.time)>Date.now()) return null;
  const command = /^\/life\s+(on|off|auto)$/i.exec(String(msg.plain || msg.text || '').trim());
  if (!command) return null;
  const file = path.join(scheduleRoot(root,role),'commands.json');
  const seen = readJson(file,{}) || {};
  const id = String(msg.messageId || '');
  if (!id || seen[key]===id) return null;
  const mode=command[1].toLowerCase();
  toggleSession(root,role,key,mode==='auto'?'auto':mode==='on');
  seen[key]=id;writeJson(file,seen);
  return mode;
}
export function sessionCurrent(root, role, key, now = Date.now()) {
  return current(scopedRoot(root, key), role, now) || current(root, role, now);
}
export function sessionContext(root, role, key, now = Date.now()) {
  if (!sessionEnabled(root, role, key)) return '';
  const item = sessionCurrent(root, role, key, now);
  return '\n【角色虚构日程】仅用于陪伴情境，不是现实经历，不代表读书/看视频/学习已完成。' +
    (item ? JSON.stringify(item) : '当前无日程，照常聊天。') +
    ' 用户本次明确要求优先。可用 schedule_view/current/adjust/toggle；/life on 开启本会话，/life off 关闭，/life auto 恢复默认关闭。\n';
}
export function imageScene(root, role, key, scene, userText = '', now = Date.now()) {
  if (!sessionEnabled(root, role, key)) return scene;
  // 本次明确的服饰要求覆盖日程；判断用户原话和实际生成描述，不信任模型传来的布尔值。
  const explicit = /(?:穿|换装|衣|裙|服|衫|袍|裤|泳装|女仆|西装|制服|外套|卫衣|dress|wear|outfit|shirt|suit|jacket|uniform)/i;
  if (explicit.test(scene)) return scene;
  if (explicit.test(userText)) return `${scene}；本次用户穿搭要求：${String(userText).slice(0,300)}`;
  const item = sessionCurrent(root, role, key, now);
  const outfit = item && [item.outfit, item.outfitNote].filter(Boolean).join('，');
  return outfit ? `${scene}；角色虚构日程穿搭参考：${outfit}（只参考衣着，不改变角色身份和体型）` : scene;
}

// 在现有 daily-life 时钟中补齐计划，不建立第二套全局定时器，也不冒充真实活动。
export function ensureDays(root, role, now = Date.now()) {
  const activities = {
    lingling: ['书店整理（虚构）', '休息与闲聊（虚构）', '晚间自由时间（虚构）'],
    feiyu: ['自由活动（虚构）', '下午休息（虚构）', '晚间闲聊（虚构）'],
    xiayizhou: ['日间值勤（虚构）', '休息（虚构）', '晚间自由时间（虚构）'],
  };
  const clothes = {lingling:'浅色针织衫与长裤',feiyu:'蓝白女仆装（体型以本次角色参考图为准）',xiayizhou:'深色衬衫与长裤'};
  scheduleRoot(root, role);
  const dates = [todayKey(now)];
  if (nowMinutes(now) >= 22 * 60 + 15) dates.push(addDays(todayKey(now), 1));
  const created = [];
  for (const date of dates) {
    const file = dayFile(root, role, date);
    if (fs.existsSync(file)) {
      // 仅补齐本适配器旧模板的空穿搭；手工日程、已调整日程、损坏文件均不动。
      const old=readJson(file);
      if (old?.generator==='local-template-v1' && old.sourceKind==='roleplay_fiction' && old.changes?.length===0 && old.items?.length && old.items.every(i=>!i.outfit&&!i.outfitNote)) {
        old.items=old.items.map(i=>({...i,outfit:i.start==='00:00'?'居家便服':clothes[role]}));
        old.generator='local-template-v2';writeJson(file,old);
      }
      continue;
    } // 损坏文件也不自动覆盖；交由人工检查。
    const spans = [['00:00','08:00','休息（虚构）'], ['08:00','12:00',activities[role][0]], ['12:00','18:00',activities[role][1]], ['18:00','24:00',activities[role][2]]];
    const data = {date, sourceKind:'roleplay_fiction', status:'planned', generator:'local-template-v2',
      items: spans.map(([start,end,activity]) => cleanItem({start,end,activity,outfit:start==='00:00'?'居家便服':clothes[role]})), changes:[]};
    fs.mkdirSync(path.dirname(file), {recursive:true});
    try { fs.writeFileSync(file, JSON.stringify(data,null,2), {flag:'wx'}); created.push(date); }
    catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  return created;
}

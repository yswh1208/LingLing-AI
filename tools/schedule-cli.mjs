#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adjust, current, outfitHint, todayKey, toggleSession, view } from '../src/schedule/role-schedule.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [action, role, ...rest] = process.argv.slice(2);
const arg = (name, fallback = '') => { const at = rest.indexOf('--' + name); return at >= 0 ? rest[at + 1] : fallback; };
if (!['lingling', 'feiyu', 'xiayizhou'].includes(role)) { console.error('角色必须是 lingling/feiyu/xiayizhou'); process.exit(2); }
if (action === 'view') console.log(JSON.stringify(view(ROOT, role, rest[0] || 'today'), null, 2));
else if (action === 'current') console.log(JSON.stringify({ current: current(ROOT, role), outfitHint: outfitHint(ROOT, role) }, null, 2));
else if (action === 'adjust') console.log(JSON.stringify(adjust(ROOT, role, {
  day: arg('day', 'today'),
  start: arg('start'), end: arg('end'), activity: arg('activity'),
  location: arg('location'), detail: arg('detail'), outfit: arg('outfit'),
  outfitNote: arg('outfit-note'), scene: arg('scene'), situation: arg('situation'), reason: arg('reason'),
}), null, 2));
else if (action === 'toggle') console.log(JSON.stringify(toggleSession(ROOT, role, rest[0], rest[1] === 'on'), null, 2));
else { console.error('用法：schedule-cli view|current|adjust|toggle <role> ...'); process.exit(2); }

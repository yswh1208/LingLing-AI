import path from 'node:path';
import fs from 'node:fs';

export const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
export const STATE_DIR = path.join(REPO_ROOT, 'state');
export const LEISURE_DIR = path.join(STATE_DIR, 'leisure');
export const ALBUM_DIR = path.join(STATE_DIR, 'album');

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function writeJsonAtomic(file, value) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

export function appendJsonl(file, value) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(value) + '\n', 'utf8');
}

export function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  } catch { return []; }
}

// 只允许访问 state/leisure 与 state/album 下的路径，防止越界读取用户文件。
export function assertInside(root, target) {
  const rel = path.relative(root, path.resolve(target));
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('路径越界：只允许访问休闲/相册目录');
  }
  return path.resolve(target);
}

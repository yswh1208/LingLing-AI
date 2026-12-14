import path from 'node:path';
import { LEISURE_DIR, readJson, writeJsonAtomic, ensureDir } from './paths.js';

const FILE = path.join(LEISURE_DIR, 'video-config.json');
const DEFAULT = {
  biliCookie: '',           // 形如 SESSDATA=xxxx; bili_jct=...（本机保存，不进日志/提示词）
  popularFallback: true     // 搜索被风控时用热门流兜底
};

// 用户可能只贴了 SESSDATA 的值（不含键名），这里自动补全。
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// B 站风控需要 buvid3/buvid4 指纹；缺失时自动申请并持久化（只读接口用）
export async function ensureBuvid() {
  const cfg = loadVideoConfig();
  const cookie = normalizeCookie(cfg.biliCookie);
  if (/buvid3=/.test(cookie) && /buvid4=/.test(cookie)) return cookie;
  try {
    const res = await fetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
      signal: AbortSignal.timeout(12000)
    });
    const j = await res.json();
    const b3 = j?.data?.b_3; const b4 = j?.data?.b_4;
    if (!b3) return cookie;
    const merged = cookie + (cookie ? '; ' : '') + 'buvid3=' + b3 + '; buvid4=' + b4;
    saveVideoConfig({ biliCookie: merged });
    return merged;
  } catch { return cookie; }
}

export function normalizeCookie(raw) {
  const v = String(raw || '').trim().replace(/^['"]|['"]$/g, '');
  if (!v) return '';
  if (/[A-Za-z0-9_]+=/.test(v)) return v;
  return 'SESSDATA=' + v;
}

export function loadVideoConfig() {
  const saved = readJson(FILE, null);
  const merged = { ...DEFAULT, ...(saved ?? {}) };
  if (process.env.BILI_COOKIE) merged.biliCookie = process.env.BILI_COOKIE;
  merged.biliCookie = normalizeCookie(merged.biliCookie);
  return merged;
}

export function saveVideoConfig(patch) {
  ensureDir(LEISURE_DIR);
  const next = { ...loadVideoConfig(), ...patch };
  writeJsonAtomic(FILE, next);
  return { biliCookie: next.biliCookie ? '已配置(' + next.biliCookie.length + '字符)' : '(空)', popularFallback: next.popularFallback };
}
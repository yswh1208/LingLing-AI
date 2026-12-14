import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { synthesize, cacheStats } from './tts.js';
import { breezeblueReadiness } from './breezeblue.js';
import { gptSovitsReadiness } from './gpt-sovits.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'voice');
const SETTINGS = path.join(DIR, 'settings.json');
const USAGE = path.join(DIR, 'usage.jsonl');
const CONTACTS = path.join(DIR, 'contacts.json');

const DEFAULTS = {
  enabled: true,
  provider: 'mock',              // 需要真人音色时改成 azure 并填 apiKey/region
  apiKey: '',
  region: '',
  dailyLimit: 200,               // 全局每日上限（兜底）
  perContactDailyLimit: 20,      // 每个联系人每天最多几条
  maxChars: 120,                 // 单条最长字符
  minIntervalMinutes: 30,        // 主动语音间隔
  autoProbability: 0.15,         // 普通聊天里主动用语音的概率
  providers: { siliconflow: { apiKey: '', model: 'FunAudioLLM/CosyVoice2-0.5B' }, minimax: { apiKey: '', model: 'speech-02-hd' },
    // BreezeBlue：端点与字段必须按官方文档填；未配置时明确报错，不猜接口。
    breezeblue: { enabled: false, endpoint: '', apiKey: '', authHeader: 'authorization', authPrefix: 'Bearer ', textField: 'text', voiceField: 'voice_id', formatField: 'format', format: 'mp3', responseKind: 'binary' } },
  voices: {
    lingling: { provider: 'siliconflow', voice: 'FunAudioLLM/CosyVoice2-0.5B:anna' },
    feiyu: { provider: 'siliconflow', voice: 'FunAudioLLM/CosyVoice2-0.5B:diana' },
    xiayizhou: { provider: 'minimax', voice: 'Chinese (Mandarin)_Gentle_Youth', model: 'speech-02-hd', speed: 0.97 }
  },
  cache: true
};

function readJson(p, fallback) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; } }
function writeJson(p, data) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8'); }

// providers 必须逐层合并：某实例只保存了 siliconflow 的 Key 时，
// minimax / breezeblue 的默认字段不能被整体覆盖掉（旧实现是浅合并，会丢）。
function mergeProviders(base = {}, patch = {}) {
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(patch || {})]);
  const out = {};
  for (const k of keys) out[k] = { ...(base?.[k] || {}), ...(patch?.[k] || {}) };
  return out;
}

export function readSettings() {
  const s = readJson(SETTINGS, null) || {};
  return {
    ...DEFAULTS,
    ...s,
    providers: mergeProviders(DEFAULTS.providers, s.providers),
    voices: { ...DEFAULTS.voices, ...(s.voices || {}) }
  };
}
export function saveSettings(patch) {
  const p = patch || {};
  const base = readSettings();
  const next = { ...base, ...p };
  next.providers = mergeProviders(base.providers, p.providers || {});
  next.voices = { ...base.voices, ...(p.voices || {}) };
  writeJson(SETTINGS, next);
  return next;
}

// 每个联系人独立：text=只发文字；allow=允许语音
export function contactMode(key) {
  const all = readJson(CONTACTS, {}) || {};
  return all[key] || 'allow';
}
export function setContactMode(key, mode) {
  if (!['text', 'allow'].includes(mode)) throw new Error('模式只能是 text 或 allow');
  const all = readJson(CONTACTS, {}) || {};
  all[key] = mode;
  writeJson(CONTACTS, all);
  return all;
}

function todayUsage(now = Date.now()) {
  const today = new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  try {
    return fs.readFileSync(USAGE, 'utf8').split('\n').filter(Boolean)
      .flatMap(l => { try { const u=JSON.parse(l); return Number.isFinite(Date.parse(u.at)) && new Date(u.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}) === today ? [u] : []; } catch { return []; } });
  } catch { return []; }
}

function logUsage(entry) {
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(USAGE, JSON.stringify({ ...entry, at: new Date().toISOString() }) + '\n', 'utf8');
}

export function voiceStats() {
  const used = todayUsage();
  const sends = used.filter((u) => u.kind !== 'synth' && u.kind !== 'quota_notice');
  const synthFails = used.filter((u) => u.kind === 'synth' && u.ok === false);
  const perContact = {};
  for (const u of sends) {
    if (!u.key) continue;
    perContact[u.key] = perContact[u.key] || { ok: 0, failed: 0, unknown: 0 };
    if (u.sent === true) perContact[u.key].ok++;
    else if (u.uncertain === true) perContact[u.key].unknown++;
    else perContact[u.key].failed++;
  }
  return {
    todayCount: sends.filter((u) => u.sent === true).length,
    todaySynthFailed: synthFails.length,
    perContact,
    todayFailed: sends.filter((u) => u.ok === false && u.uncertain !== true).length,
    todayUncertain: sends.filter((u) => u.uncertain === true).length,
    lastFailure: [...used].reverse().find((u) => u.ok === false)?.reason ?? null,
    cache: cacheStats(),
    recent: used.slice(-10).reverse()
  };
}

// 语音决策：explicit=主人明确要求；auto=模型自行决定
// 额度只认「确认发送成功」（sent===true），合成失败与结果不确定都不占成功额度。
export function decide({ key, explicit, now = Date.now() }) {
  const s = readSettings();
  if (!s.enabled) return { ok: false, reason: '语音功能已关闭' };
  if (contactMode(key) === 'text') return { ok: false, reason: '这个联系人被设为只发文字' };
  const used = todayUsage(now);
  const sentCount = used.filter((u) => u.sent === true).length;
  if (sentCount >= Number(s.dailyLimit)) return { ok: false, reason: '今天全局语音额度用完了（' + sentCount + '/' + s.dailyLimit + '）' };
  const usedByContact = used.filter((u) => u.key === key && u.sent === true).length;
  if (usedByContact >= Number(s.perContactDailyLimit) && !explicit) {
    return { ok: false, reason: '今天一般只发 ' + s.perContactDailyLimit + ' 条语音，已经用完啦；你还想听的话，直接跟我说。' };
  }
  if (!explicit) {
    if (Math.random() > Number(s.autoProbability)) return { ok: false, reason: '这次决定用文字（概率）' };
    const lastAuto = [...used].reverse().find((u) => u.sent === true && !u.explicit && u.key === key);
    if (lastAuto) {
      const mins = (now - new Date(lastAuto.at).getTime()) / 60000;
      if (mins < Number(s.minIntervalMinutes)) return { ok: false, reason: '距离上一条主动语音不到 ' + s.minIntervalMinutes + ' 分钟' };
    }
  }
  return { ok: true, settings: s, quotaNotice: usedByContact >= Number(s.perContactDailyLimit) && !used.some(u => u.key === key && u.kind === 'quota_notice') ? '今天一般只发 ' + s.perContactDailyLimit + ' 条语音，不过你还想听，我就继续说给你听。' : null };
}

// 返回 { provider, voice, model, apiKey, providerConfig, ready }：不同角色可以用不同供应商
export function voiceFor(role) {
  const s = readSettings();
  const raw = role === 'feiyu' ? s.voices.feiyu : (role === 'xiayizhou' ? s.voices.xiayizhou : s.voices.lingling);
  const voiceOf = (v) => (typeof v === 'string' ? v : v?.voice);
  if (role === 'xiayizhou' && !voiceOf(raw)) throw new Error('夏以昼的男性音色尚未配置，已改用文字');
  if (typeof raw === 'string') {
    const providerCfg = (s.providers || {})[s.provider] || {};
    return {
      provider: s.provider,
      voice: raw,
      model: s.model || providerCfg.model,
      apiKey: providerCfg.apiKey || s.apiKey,
      providerConfig: providerCfg,
      ready: providerCfg.apiKey || s.apiKey ? { ready: true, missing: [] } : { ready: false, missing: ['apiKey'] }
    };
  }
  const provider = raw?.provider || s.provider;
  const providerCfg = (s.providers || {})[provider] || {};
  const apiKey = providerCfg.apiKey || s.apiKey;
  const ready = provider === 'gpt_sovits' ? gptSovitsReadiness(providerCfg) : provider === 'breezeblue'
    ? breezeblueReadiness(providerCfg)
    : { ready: Boolean(provider === 'mock' || apiKey), missing: apiKey ? [] : ['apiKey'] };
  return {
    provider,
    voice: raw?.voice,
    model: raw?.model || providerCfg.model || s.model,
    apiKey,
    speed: raw?.speed,
    postFilter: raw?.postFilter || '',
    providerConfig: providerCfg,
    ready
  };
}

// 合成：失败返回错误，由上层决定是否退回文字
export async function synthesizeFor({ text, role, key = null }) {
  const s = readSettings();
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('待朗读文本为空');
  if (trimmed.length > Number(s.maxChars)) throw new Error('语音文本超过 ' + s.maxChars + ' 字，请改用文字');
  const target = voiceFor(role);
  const voice = target.voice;
  const started = Date.now();
  if (!target.ready?.ready) {
    const missing = (target.ready?.missing || []).join(' / ') || 'apiKey';
    const reason = `${target.provider} 缺少 ${missing}，已改用文字`;
    logUsage({ kind: 'synth', ok: false, sent: false, key, role, voice, provider: target.provider, chars: trimmed.length, reason });
    throw new Error(reason);
  }
  try {
    const out = await synthesize({
      text: trimmed,
      voice,
      cfg: {
        ...s,
        provider: target.provider,
        model: target.model,
        apiKey: target.apiKey,
        speed: target.speed,
        postFilter: target.postFilter,
        breezeblue: s.providers?.breezeblue || {}
      }
    });
    return { ...out, ms: Date.now() - started };
  } catch (error) {
    logUsage({ kind: 'synth', ok: false, sent: false, key, role, voice, provider: target.provider, chars: trimmed.length, reason: String(error?.message ?? error).slice(0, 160) });
    throw error;
  }
}

export function recordQuotaNotice(key) { logUsage({ key, kind: 'quota_notice' }); }

// 发送记录语义：
//   ok===true  → status=sent，计入成功额度
//   ok===false 且 uncertain===true → status=unknown，不计额度、不自动重发
//   ok===false → status=failed，不计额度
export function recordSend({ key, role, text, messageId, ok, reason, explicit = false, uncertain = false, provider, voice }) {
  const sent = ok === true;
  const status = sent ? 'sent' : (uncertain ? 'unknown' : 'failed');
  logUsage({
    kind: 'send',
    ok: sent,
    sent,
    uncertain: !sent && uncertain === true,
    status,
    explicit,
    key,
    role,
    provider: provider ?? null,
    voice: voice ?? null,
    chars: String(text || '').length,
    messageId: messageId ?? null,
    reason: reason ?? null
  });
}

export function digest(text) {
  return crypto.createHash('sha1').update(String(text || '').trim()).digest('hex').slice(0, 12);
}

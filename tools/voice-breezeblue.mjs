#!/usr/bin/env node
// 大肥鱼 BreezeBlue 音色配置入口（本机 CLI）
//
//   node tools/voice-breezeblue.mjs status
//   node tools/voice-breezeblue.mjs key <BRZ_API_KEY>      # 写入本机配置，不打印 Key
//   node tools/voice-breezeblue.mjs key --stdin            # 从标准输入读取，避免 Key 出现在进程参数
//   node tools/voice-breezeblue.mjs use clever|dreamy      # 切换大肥鱼到机灵版/迷糊版
//   node tools/voice-breezeblue.mjs test [clever|dreamy]   # 本地真实合成一段并落盘
//
// 说明：
// - 只改 runtime/feiyu/state/voice/settings.json；零零与夏以昼的音色不受影响。
// - Key 缺省时 keep 现有 siliconflow，不把未配置的服务设为唯一通道。
// - 兑换码 DAFEIYU 不是 API Key，不能填在这里。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETTINGS = path.join(root, 'runtime', 'feiyu', 'state', 'voice', 'settings.json');
const VOICES = { clever: 'voc_u3nxkd5578wc', dreamy: 'voc_8yud7hz7c9q2' };

const read = () => JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const write = (j) => fs.writeFileSync(SETTINGS, JSON.stringify(j, null, 2), 'utf8');
const bbOf = (j) => ({ enabled: false, endpoint: 'https://api.breeze.blue', apiKey: '', ...(j.providers?.breezeblue || {}) });

const action = String(process.argv[2] || 'status');
const arg = action === 'key' && process.argv[3] === '--stdin'
  ? fs.readFileSync(0, 'utf8').trim()
  : String(process.argv[3] || '').trim();

function status() {
  const j = read();
  const bb = bbOf(j);
  const feiyu = j.voices?.feiyu || {};
  const missing = [];
  if (!bb.apiKey) missing.push('apiKey');
  console.log(JSON.stringify({
    settingsFile: SETTINGS,
    breezeblue: { enabled: bb.enabled, endpoint: bb.endpoint, apiKey: bb.apiKey ? `已配置(${bb.apiKey.length}字符)` : '缺失', defaultVoice: bb.defaultVoice || 'clever' },
    voices: VOICES,
    feiyuCurrent: { provider: feiyu.provider || '(默认)', voice: feiyu.voice || '(默认)' },
    ready: missing.length === 0,
    missing,
    next: missing.length ? '先执行：node tools/voice-breezeblue.mjs key <BRZ_API_KEY>' : '可以执行：node tools/voice-breezeblue.mjs use clever'
  }, null, 2));
}

async function main() {
  if (action === 'status') return status();

  if (action === 'key') {
    if (!/^brz_[A-Za-z0-9_-]+$/.test(arg)) { console.error('Key 格式应为 brz_ 开头的完整密钥；兑换码不是 Key'); process.exitCode = 1; return; }
    const j = read();
    j.providers = j.providers || {};
    j.providers.breezeblue = { ...bbOf(j), apiKey: arg, enabled: true, endpoint: 'https://api.breeze.blue', authHeader: 'xi-api-key', authPrefix: '' };
    write(j);
    console.log('已写入 breezeblue.apiKey（未打印），enabled=true。下一步：node tools/voice-breezeblue.mjs use clever');
    return;
  }

  if (action === 'use') {
    if (!VOICES[arg]) { console.error('用法：use clever|dreamy'); process.exitCode = 1; return; }
    const j = read();
    const bb = bbOf(j);
    if (!bb.apiKey) { console.error('缺少 BreezeBlue API Key：先执行 key <BRZ_API_KEY>，未切换，原音色保持不变。'); process.exitCode = 1; return; }
    j.voices = j.voices || {};
    j.voices.feiyu = { provider: 'breezeblue', voice: VOICES[arg], model: '', speed: 1, breezeblueVoiceName: arg };
    write(j);
    console.log(`大肥鱼已切到 BreezeBlue ${arg}（${VOICES[arg]}）。回滚：把 voices.feiyu.provider 改回 siliconflow。`);
    return;
  }

  if (action === 'test') {
    const which = VOICES[arg] ? arg : 'clever';
    const { synthesize } = await import('../src/voice/tts.js');
    const j = read();
    const bb = bbOf(j);
    if (!bb.apiKey) { console.error('缺少 BreezeBlue API Key，无法真实合成（这是待配置项，不是失败）。'); process.exitCode = 1; return; }
    const t0 = Date.now();
    const out = await synthesize({ text: '这是一条 BreezeBlue 音色测试。', voice: VOICES[which], cfg: { provider: 'breezeblue', breezeblue: bb, cache: false } });
    const file = path.join(root, 'state', 'voice', 'preview', `breezeblue-${which}-${Date.now()}.mp3`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, out.buffer);
    console.log(JSON.stringify({ ok: true, file, bytes: out.buffer.length, ms: Date.now() - t0, voice: VOICES[which] }));
    return;
  }

  console.error('用法：status | key <BRZ_API_KEY> | use clever|dreamy | test [clever|dreamy]');
  process.exitCode = 2;
}

main().catch((e) => { console.error('失败：' + (e?.message || e)); process.exitCode = 1; });

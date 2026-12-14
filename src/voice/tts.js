import crypto from 'node:crypto';
import { breezeSynth } from './breezeblue.js';
import { gptSovitsSynth } from './gpt-sovits.js';
import { shapeForTts, isIntimate } from './moan.js';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const CACHE = path.join(ROOT, 'state', 'voice', 'cache');
const EDGE_TOKEN = process.env.EDGE_TOKEN || '';

// Edge 需要 Sec-MS-GEC 反爬令牌：基于 5 分钟窗口的 SHA256
function edgeGec() {
  const win = 11644473600;
  let ticks = Math.floor(Date.now() / 1000) + win;
  ticks -= ticks % 300;
  const t = String(ticks * 1e7) + EDGE_TOKEN;
  return crypto.createHash('sha256').update(t).digest('hex').toUpperCase();
}

function escapeSsml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function edgeSynth({ text, voice, rate = '+0%', pitch = '+0Hz' }) {
  return await new Promise((resolve, reject) => {
    const url = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      + '?TrustedClientToken=' + EDGE_TOKEN
      + '&Sec-MS-GEC=' + edgeGec()
      + '&Sec-MS-GEC-Version=1-130.0.2849.68'
      + '&ConnectionId=' + crypto.randomUUID().replace(/-/g, '');
    const ws = new WebSocket(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
        'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'Pragma': 'no-cache',
        'Cache-Control': 'no-cache'
      }
    });
    const chunks = [];
    let settled = false;
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      err ? reject(err) : resolve(buf);
    };
    const timer = setTimeout(() => done(new Error('Edge TTS 超时')), 30000);
    ws.on('open', () => {
      const ts = new Date().toISOString();
      ws.send('X-Timestamp:' + ts + '\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n'
        + JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } }));
      const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>"
        + "<voice name='" + voice + "'><prosody pitch='" + pitch + "' rate='" + rate + "' volume='+0%'>"
        + escapeSsml(text) + '</prosody></voice></speak>';
      ws.send('X-RequestId:' + crypto.randomUUID().replace(/-/g, '') + '\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:' + ts + 'Z\r\nPath:ssml\r\n\r\n' + ssml);
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.from(data);
        const headerLen = buf.readUInt16BE(0);
        const header = buf.subarray(2, 2 + headerLen).toString('utf8');
        const audio = buf.subarray(2 + headerLen);
        if (/Path:audio/i.test(header) && audio.length) chunks.push(audio);
      } else {
        const s = data.toString();
        if (/Path:turn\.end/.test(s)) {
          clearTimeout(timer);
          if (!chunks.length) return done(new Error('Edge TTS 没有返回音频'));
          done(null, Buffer.concat(chunks));
        }
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); done(e); });
    ws.on('close', () => { if (!settled && chunks.length) { clearTimeout(timer); done(null, Buffer.concat(chunks)); } });
  });
}

async function azureSynth({ text, voice, key, region, rate = '+0%' }) {
  if (!key || !region) throw new Error('Azure TTS 缺少 key 或 region');
  const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>"
    + "<voice name='" + voice + "'><prosody rate='" + rate + "'>" + escapeSsml(text) + '</prosody></voice></speak>';
  const res = await fetch('https://' + region + '.tts.speech.microsoft.com/cognitiveservices/v1', {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3'
    },
    body: ssml,
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error('Azure TTS 失败 HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

function mockSynth({ text }) {
  // 1 秒 8kHz 静音 WAV，用于验证链路，不发真人声音
  const sampleRate = 8000, seconds = 1, n = sampleRate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  return buf;
}

// 统一入口：按配置选供应商，带缓存
// 硅基流动（OpenAI 兼容 /v1/audio/speech）
async function siliconflowSynth({ text, voice, key, model, speed = 1 }) {
  if (!key) throw new Error('硅基流动缺少 API Key');
  const res = await fetch('https://api.siliconflow.cn/v1/audio/speech', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: model || 'FunAudioLLM/CosyVoice2-0.5B',
      input: text,
      voice: voice || 'FunAudioLLM/CosyVoice2-0.5B:anna',
      response_format: 'mp3',
      speed: Number(speed) || 1
    }),
    signal: AbortSignal.timeout(40000)
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 180);
    throw new Error('硅基流动 TTS 失败 HTTP ' + res.status + ' ' + detail);
  }
  return Buffer.from(await res.arrayBuffer());
}

// MiniMax（海螺）语音合成：返回 hex 音频
async function minimaxSynth({ text, voice, key, model, speed = 1, emotion = '' }) {
  if (!key) throw new Error('MiniMax 缺少 API Key');
  const res = await fetch('https://api.minimax.chat/v1/t2a_v2', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: model || 'speech-02-hd',
      text,
      stream: false,
      voice_setting: { voice_id: voice || 'female-shaonv', speed: Number(speed) || 1, vol: 1, pitch: 0 },
      ...(emotion ? { emotion } : {}),
      audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 }
    }),
    signal: AbortSignal.timeout(40000)
  });
  const body = await res.json().catch(() => ({}));
  const code = body?.base_resp?.status_code;
  if (!res.ok || code !== 0) throw new Error('MiniMax TTS 失败：' + (body?.base_resp?.status_msg || ('HTTP ' + res.status)));
  const hex = String(body?.data?.audio || '');
  if (!hex) throw new Error('MiniMax 没有返回音频');
  return Buffer.from(hex, 'hex');
}

function findFfmpeg() {
  const cands = [
    process.env.FFMPEG_PATH,
    path.join(ROOT, 'state', 'voice', 'ffmpeg-path.txt')
  ].filter(Boolean);
  for (const c of cands) {
    if (c.endsWith('.txt')) {
      try { const p = fs.readFileSync(c, 'utf8').trim(); if (p && fs.existsSync(p)) return p; } catch {}
    } else if (fs.existsSync(c)) return c;
  }
  const guess = path.join(process.env.USERPROFILE || 'C:/Users/USER', '.dsh', 'dsh-runtimes', 'dsh-plugin-desktop-primary-runtime', 'dependencies', 'python', 'Lib', 'site-packages', 'imageio_ffmpeg', 'binaries', 'ffmpeg-win-x86_64-v7.1.exe');
  if (fs.existsSync(guess)) return guess;
  return 'ffmpeg';
}

// 生成后处理：削高频/压缩等，让声音更柔和。用 ffmpeg 处理一遍，缓存键里带上 filter。
async function applyPostFilter(buffer, filter) {
  if (!filter) return buffer;
  const os = await import('node:os');
  const { spawn } = await import('node:child_process');
  const ff = findFfmpeg();
  const stamp = Date.now() + '-' + Math.random().toString(16).slice(2, 8);
  const inFile = path.join(os.tmpdir(), 'tts-in-' + stamp + '.mp3');
  const outFile = path.join(os.tmpdir(), 'tts-out-' + stamp + '.mp3');
  fs.writeFileSync(inFile, buffer);
  await new Promise((resolve, reject) => {
    const child = spawn(ff, ['-hide_banner', '-loglevel', 'error', '-y', '-i', inFile, '-af', filter, '-acodec', 'libmp3lame', '-q:a', '2', outFile], { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += String(d); });
    child.on('error', reject);
    child.on('exit', (code) => {
      try { fs.unlinkSync(inFile); } catch {}
      if (code === 0 && fs.existsSync(outFile)) resolve(null);
      else reject(new Error('后处理失败：' + err.slice(0, 120)));
    });
  });
  const out = fs.readFileSync(outFile);
  try { fs.unlinkSync(outFile); } catch {}
  return out;
}

export async function synthesize({ text, voice, cfg = {} }) {
  const provider = String(cfg.provider || 'edge');
  if (provider === 'gpt_sovits') return gptSovitsSynth({ text, config: cfg.providers?.gpt_sovits || {}, fetchImpl: cfg.fetchImpl });
  const key = String(cfg.apiKey || '');
  const region = String(cfg.region || '');
  const rate = String(cfg.rate || '+0%');
  const model = String(cfg.model || '');
  const speed = Number(cfg.speed) || 1;
  const raw = String(text || '').trim();
  const breezeblue = cfg.breezeblue || cfg.providers?.breezeblue || {};
  const intimate = isIntimate(raw);
  // 亲昵标记只用于判定场景，不送进模型；呻吟标记交给 shapeForTts 按模型能力翻译。
  const marked = intimate ? raw.replace(/^[〔【\[(（]\s*亲昵\s*[〕】\])）]\s*/, '') : raw;
  const body = marked.slice(0, Number(cfg.maxChars || 200));
  if (!body) throw new Error('待朗读文本为空');

  // 实际送进 TTS 的文本：模型支持 v3 标签时换成 [moans] 这类标签，否则换成气口短音节。
  const spoken = provider === 'breezeblue'
    ? shapeForTts(body, String(breezeblue.model || model || ''))
    : shapeForTts(body, model);

  // 亲昵场景单独走一套后处理：正常语音的音色不受影响。
  const postFilter = String((intimate ? (breezeblue.intimatePostFilter || cfg.postFilter) : cfg.postFilter) || '');
  const format = provider === 'breezeblue' ? String(breezeblue.outputFormat || 'mp3') : 'mp3';
  // 缓存键必须区分实际影响音频的参数：换音色/换模型/改语速/改语气指令后不能命中旧缓存。
  const cacheKey = crypto.createHash('sha1')
    .update([provider, voice, model, speed, rate, body, spoken, postFilter, format, String(intimate),
             provider === 'breezeblue' ? String(breezeblue.model || '') : '',
             provider === 'breezeblue' ? String(breezeblue.intimateInstructions || breezeblue.instructions || '') : '',
             provider === 'breezeblue' ? (breezeblue.endpoint || '') : ''].join('|'))
    .digest('hex');
  const cacheFile = path.join(CACHE, cacheKey + '.' + (format === 'wav' ? 'wav' : 'mp3'));
  if (cfg.cache !== false && fs.existsSync(cacheFile)) {
    return { buffer: fs.readFileSync(cacheFile), cached: true, provider, voice, format };
  }

  let buffer;
  if (provider === 'mock') buffer = mockSynth({ text: spoken });
  else if (provider === 'minimax') buffer = await minimaxSynth({ text: spoken, voice, key, model, speed: intimate ? Math.min(speed, 0.92) : speed, emotion: intimate ? 'happy' : '' });
  else if (provider === 'siliconflow') buffer = await siliconflowSynth({ text: spoken, voice, key, model, speed });
  else if (provider === 'azure') buffer = await azureSynth({ text: spoken, voice, key, region, rate });
  else if (provider === 'breezeblue') buffer = (await breezeSynth({ text: spoken, voice, cfg: intimate ? { ...breezeblue, instructions: breezeblue.intimateInstructions || breezeblue.instructions } : breezeblue, fetchImpl: cfg.fetchImpl })).buffer;
  else buffer = await edgeSynth({ text: spoken, voice: cfg.edgeVoice || voice, rate });

  buffer = await applyPostFilter(buffer, postFilter);
  if (cfg.cache !== false) {
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(cacheFile, buffer);
  }
  return { buffer, cached: false, provider, voice, format };
}

export function cacheStats() {
  try {
    const files = fs.readdirSync(CACHE).filter((f) => f.endsWith('.mp3'));
    const bytes = files.reduce((n, f) => n + fs.statSync(path.join(CACHE, f)).size, 0);
    return { files: files.length, bytes };
  } catch { return { files: 0, bytes: 0 }; }
}

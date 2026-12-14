// Breeze Blue 语音适配层（官方接口契约，2026-10-31 由 docs.breezeblue.ai/openapi.json 核实）
//
// 接口：POST https://api.breeze.blue/v1/text-to-speech/{voice_id}?output_format=mp3
// 鉴权：xi-api-key: <key>（官方同时接受 Authorization: Bearer <key>）
// 请求体：{ text, model_id?, instructions?, language_code?, voice_settings?: { guidance_scale } }
// 返回：二进制音频（Content-Type 随 output_format），响应头 history-item-id
// 错误：HTTP 4xx/5xx + JSON（VALIDATION_ERROR / RESOURCE_NOT_FOUND / …）
// 限制：默认单次 1000 字符；本层默认 300，避免 QQ 语音过长。
//
// 说明：端点/字段来自官方 OpenAPI，不再依赖“猜”；
// 旧配置里的 textField/voiceField/formatField/responseKind 写法仍然兼容，但已不是主路径。

import https from 'node:https';

// TLS 握手到 api.breeze.blue 会随机卡住：实测 TCP 443 一百次全通，但 TLS 约 1/3 挂起 8s+。
// 修法：① 连接复用，握手成功一次就复用；② 握手单独计时，超时立刻重试而不是等整体超时。
const keepAliveAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 15000,
  maxSockets: 6,
  maxFreeSockets: 3,
  scheduling: 'lifo'
});

// Optional per-role transport for hosts where fetch's connection pool fails.
// TLS verification and the configured HTTPS hostname remain unchanged.
export function nativeHttpsFetch(url, options = {}) {
  const connectTimeoutMs = Number(options.connectTimeoutMs) || 5000;
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: options.method || 'GET',
      headers: options.headers,
      agent: keepAliveAgent,
      signal: options.signal
    }, response => {
      const parts = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 16 * 1024 * 1024) request.destroy(Error('BreezeBlue response too large'));
        else parts.push(chunk);
      });
      response.on('error', reject);
      response.on('end', () => resolve(new Response(Buffer.concat(parts), { status: response.statusCode, headers: response.headers })));
    });
    // 只有"还在建连"的 socket 才计时；复用中的 keep-alive socket 直接跳过。
    request.on('socket', socket => {
      if (!socket.connecting) return;
      const timer = setTimeout(() => socket.destroy(Object.assign(new Error('TLS 握手超时'), { code: 'ETLSCONNECT' })), connectTimeoutMs);
      const clear = () => clearTimeout(timer);
      socket.once('secureConnect', clear);
      socket.once('error', clear);
      socket.once('close', clear);
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

const DEFAULT_CONFIG = {
  enabled: false,
  endpoint: 'https://api.breeze.blue', // 官方主机；也接受形如 https://api.breeze.blue/v1/text-to-speech 的前缀
  apiKey: '',
  authHeader: 'xi-api-key',
  authPrefix: '',
  model: '',                 // 留空则不传 model_id，由服务端按语言默认
  instructions: '',          // 可选的语气指令
  intimateInstructions: '亲密时的成年女性说话：声音放低、气息多于声音，尾音发软、带一点喘，语速比平时慢，句子之间留停顿；不播音腔、不夹嗓子、不刻意甜，像贴着耳朵说。需要时可以只有短音节（嗯、啊、别），不把呻吟念成台词。', // 文本以〔亲昵〕开头时用它
  languageCode: 'zh',        // 中文
  guidanceScale: 0,          // 0 = 不传；官方范围 1.0–10.0
  outputFormat: 'mp3',       // mp3 | wav | flac | pcm | aac | opus | mp3_24000_128 …
  timeoutMs: 30000,
  connectTimeoutMs: 5000,   // TLS 握手超时；超时立即换一次重试
  retries: 2,                // 本机到 api.breeze.blue 的连接偶发挂起，按次重试；4xx 不重试
  maxChars: 300,
  voices: {                  // 音色别名 → voice_id，供设置页引用
    clever: 'voc_u3nxkd5578wc', // 大肥鱼·机灵版
    dreamy: 'voc_8yud7hz7c9q2'  // 大肥鱼·迷糊版
  }
};

function mergeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = { ...DEFAULT_CONFIG, ...src };
  out.voices = { ...DEFAULT_CONFIG.voices, ...(src.voices || {}) };
  return out;
}

export function breezeblueConfig(raw = {}) {
  return mergeConfig(raw);
}

/** 未配置时给出明确阻塞点，供路由检查/指令中心展示，而不是静默失败。 */
export function breezeblueReadiness(raw = {}) {
  const cfg = mergeConfig(raw);
  const missing = [];
  if (!cfg.apiKey) missing.push('apiKey');
  if (!cfg.endpoint) missing.push('endpoint');
  return {
    ready: missing.length === 0,
    enabled: cfg.enabled !== false,
    missing,
    endpoint: cfg.endpoint || '',
    note: missing.length
      ? `BreezeBlue 未配置：缺少 ${missing.join(' / ')}（端点为官方 ${DEFAULT_CONFIG.endpoint}，需填 API Key）`
      : 'BreezeBlue 配置齐备'
  };
}

function buildUrl(cfg, voice) {
  const base = String(cfg.endpoint || '').replace(/\/+$/, '');
  if (!base) throw new Error('BreezeBlue 未配置 endpoint');
  const id = encodeURIComponent(String(voice || '').trim());
  if (!id) throw new Error('BreezeBlue 缺少 voice_id');
  const url = /\/text-to-speech$/i.test(base)
    ? `${base}/${id}`
    : `${base}/v1/text-to-speech/${id}`;
  const qs = cfg.outputFormat ? `?output_format=${encodeURIComponent(cfg.outputFormat)}` : '';
  return url + qs;
}

function buildPayload(cfg, text) {
  const payload = { text };
  if (cfg.model) payload.model_id = cfg.model;
  if (cfg.instructions) payload.instructions = cfg.instructions;
  if (cfg.languageCode) payload.language_code = cfg.languageCode;
  const scale = Number(cfg.guidanceScale);
  if (Number.isFinite(scale) && scale > 0) payload.voice_settings = { guidance_scale: scale };
  return payload;
}

async function readError(res) {
  const raw = await res.text().catch(() => '');
  let detail = raw;
  try {
    const j = JSON.parse(raw);
    detail = j.detail || j.message || j.error?.message || j.error || raw;
    if (typeof detail === 'object') detail = JSON.stringify(detail);
  } catch {}
  return String(detail || '').slice(0, 300);
}

export async function breezeSynth({ text, voice, cfg = {}, fetchImpl = fetch } = {}) {
  const conf = mergeConfig(cfg);
  const readiness = breezeblueReadiness(conf);
  if (!readiness.ready) throw new Error(readiness.note);
  const body = String(text || '').trim();
  if (!body) throw new Error('待合成文本为空');
  if (body.length > Number(conf.maxChars)) throw new Error(`单条语音最多 ${conf.maxChars} 字`);

  const headers = { 'content-type': 'application/json', accept: 'audio/*' };
  if (conf.authHeader) headers[conf.authHeader] = `${conf.authPrefix || ''}${conf.apiKey}`;
  const url = buildUrl(conf, voice);
  const attempts = Math.max(1, Number(conf.retries ?? 2) + 1);
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await (conf.nativeHttps ? nativeHttpsFetch : fetchImpl)(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildPayload(conf, body)),
        // 每次尝试的总超时；握手另有 connectTimeoutMs 单独兜底，坏连接不会拖满整个超时。
        signal: AbortSignal.timeout(Number(conf.timeoutMs) || 30000),
        connectTimeoutMs: Number(conf.connectTimeoutMs) || 5000
      });

      if (!res.ok) {
        const detail = await readError(res);
        const code = res.headers.get('x-breeze-error-code') || '';
        const error = new Error(`BreezeBlue 合成失败 HTTP ${res.status}${code ? ' ' + code : ''}${detail ? '：' + detail : ''}`);
        // 鉴权/参数/音色不存在属于确定性失败，重试没有意义；只有 429/5xx 才重试。
        if (res.status < 500 && res.status !== 429) throw Object.assign(error, { definitive: true });
        lastError = error;
      } else {
        const buffer = Buffer.from(await res.arrayBuffer());
        if (!buffer.length) throw Object.assign(new Error('BreezeBlue 返回空音频'), { definitive: true });
        const historyId = res.headers.get('history-item-id') || null;
        const mime = res.headers.get('content-type') || `audio/${conf.outputFormat || 'mp3'}`;
        return { buffer, mime, provider: 'breezeblue', voice, historyId, format: conf.outputFormat, attempts: attempt };
      }
    } catch (error) {
      if (error?.definitive) throw error;
      lastError = error;
    }
    if (attempt < attempts) await new Promise((r) => setTimeout(r, 500 * attempt));
  }
  throw new Error(`BreezeBlue 合成失败（已重试 ${attempts} 次）：${String(lastError?.message ?? lastError)}`);
}

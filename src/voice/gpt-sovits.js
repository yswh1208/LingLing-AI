import fs from 'node:fs';

export function gptSovitsReadiness(config = {}) {
  const missing = [];
  let endpoint;
  try {
    endpoint = new URL(config.endpoint);
    if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)
        || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw Error();
  } catch { missing.push('本机 HTTP endpoint'); }
  if (config.enabled !== true) missing.push('enabled');
  if (!config.refAudioPath || !fs.existsSync(config.refAudioPath)) missing.push('参考录音');
  if (!String(config.promptText || '').trim()) missing.push('参考录音对应文字');
  return { ready: missing.length === 0, missing };
}

// An isolated GPT-SoVITS server owns the loaded model. No cloud fallback or voice switching.
export async function gptSovitsSynth({ text, config = {}, fetchImpl = fetch }) {
  const state = gptSovitsReadiness(config);
  if (!state.ready) throw Error('本地音色尚未就绪：' + state.missing.join(' / '));
  const body = String(text || '').trim();
  if (!body || body.length > 300) throw Error('本地语音要求 1 至 300 字');
  const response = await fetchImpl(config.endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'audio/wav' },
    redirect: 'error',
    signal: AbortSignal.timeout(Number(config.timeoutMs) || 90000),
    body: JSON.stringify({
      text: body, text_lang: 'zh', ref_audio_path: config.refAudioPath,
      prompt_text: config.promptText, prompt_lang: 'zh',
      text_split_method: 'cut5', media_type: 'wav', streaming_mode: false,
      speed_factor: Number(config.speed) || 1,
      seed: 42,
    }),
  });
  if (!response.ok) throw Error('本地音色合成失败，HTTP ' + response.status);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 44 || buffer.subarray(0, 4).toString() !== 'RIFF'
      || buffer.subarray(8, 12).toString() !== 'WAVE') throw Error('本地音色未返回有效 WAV');
  return { buffer, provider: 'gpt_sovits', voice: 'xiayizhou-reference-v1', format: 'wav', cached: false };
}

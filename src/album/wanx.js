import fs from 'node:fs';
import path from 'node:path';
import { loadAlbumConfig } from './store.js';

const REGION_HOSTS = {
  'cn-beijing': 'https://dashscope.aliyuncs.com',
  'ap-southeast-1': 'https://dashscope-intl.aliyuncs.com'
};

function baseUrl(region) {
  return REGION_HOSTS[region] ?? REGION_HOSTS['cn-beijing'];
}

function describeError(status, body) {
  try {
    const p = JSON.parse(body);
    return 'HTTP ' + status + '：' + String(p.message || p.code || body).slice(0, 300);
  } catch { return 'HTTP ' + status + '：' + String(body).slice(0, 300); }
}

// wan2.7-image 是多模态生成模型：同步调用 /multimodal-generation/generation，
// 结果在 output.choices[0].message.content[].image，不走异步 task 轮询。
export async function generateImage(prompt, { refImg = null, refImgs = [], size = null, promptExtend = true, fetchImpl = fetch } = {}) {
  const cfg = loadAlbumConfig();
  if (!cfg.apiKey) throw new Error('未配置通义万相 API Key（设置 → 零零相册）');

  const content = imageContent(prompt,{refImg,refImgs});

  const body = {
    model: cfg.model,
    input: { messages: [{ role: 'user', content }] },
    parameters: { size: size || cfg.size || '1024*1024', n: 1, ...(promptExtend?{prompt_extend:true}:{}) }
  };

  const res = await fetchImpl(baseUrl(cfg.region) + '/api/v1/services/aigc/multimodal-generation/generation', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + cfg.apiKey, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000)
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(describeError(res.status, raw));

  let data;
  try { data = JSON.parse(raw); } catch { throw new Error('返回不是 JSON：' + raw.slice(0, 200)); }
  const parts = data?.output?.choices?.[0]?.message?.content ?? [];
  const url = parts.find((p) => p && p.image)?.image;
  if (!url) throw new Error('接口没有返回图片地址：' + raw.slice(0, 200));
  return { url, requestId: data.request_id ?? null };
}

export async function downloadImage(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error('下载图片失败 HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}

export function toDataUrl(file, maxBytes = 20 * 1024 * 1024) {
  if (!file) return null;
  const stat = fs.statSync(file);
  if (stat.size > maxBytes) return null;
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
  return 'data:' + mime + ';base64,' + fs.readFileSync(file).toString('base64');
}

export async function testConnection() {
  const cfg = loadAlbumConfig();
  if (!cfg.apiKey) return { ok: false, error: '未配置 API Key' };
  try {
    const r = await generateImage('一只趴在窗台上的猫，傍晚自然光，生活摄影');
    return { ok: true, sampleUrl: r.url, requestId: r.requestId };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

export function imageContent(prompt,{refImg=null,refImgs=[]}={}){
 if(!Array.isArray(refImgs))throw Error('参考图必须为数组');const refs=refImgs.length?refImgs:(refImg?[refImg]:[]);
 if(refs.length>9)throw Error('万相最多接收9张参考图');if(refs.some(r=>typeof r!=='string'||!r))throw Error('参考图内容为空');
 return [{text:prompt},...refs.map(image=>({image}))];
}

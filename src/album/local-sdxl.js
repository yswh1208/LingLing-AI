import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PYTHON = process.env.SDXL_PYTHON || 'D:\\sd-local\\venv\\Scripts\\python.exe';
const RUNNER = process.env.SDXL_RUNNER || 'D:\\sd-local\\sdxl\\run_one.py';
const MODEL = process.env.SDXL_MODEL || 'D:\\sd-local\\models\\animagine-xl-4.0-opt.safetensors';
const IP_ADAPTER = process.env.SDXL_IP_ADAPTER || 'D:\\sd-local\\models\\ip-adapter\\ip-adapter-plus-face_sdxl_vit-h.safetensors';
const REQUEST_DIR = 'D:\\sd-local\\sdxl\\requests';
const OUTPUT_DIR = 'D:\\sd-local\\sdxl\\out\\studio';
const LOCK_FILE = 'D:\\sd-local\\sdxl\\generation.lock';

export async function withGlobalLock(fn) {
  const started = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(LOCK_FILE, 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const stat = fs.statSync(LOCK_FILE);
        if (Date.now() - stat.mtimeMs > 600000) { fs.unlinkSync(LOCK_FILE); continue; }
      } catch {}
      if (Date.now() - started > 300000) throw new Error('本地 SDXL 队列等待超时（另一个角色仍占用 8GB 显存）');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  try { return await fn(); } finally { try { fs.unlinkSync(LOCK_FILE); } catch {} }
}

export function available() {
  return [PYTHON, RUNNER, MODEL, IP_ADAPTER].every((file) => fs.existsSync(file));
}

function parseSize(size) {
  const m = /^(\d{2,4})\s*[*xX]\s*(\d{2,4})$/.exec(String(size || '').trim());
  if (!m) return { width: 832, height: 1216 };
  let width = Number(m[1]);
  let height = Number(m[2]);
  // SDXL 8GB + IP-Adapter: keep total pixels near 1.1M
  const maxPixels = 1_150_000;
  if (width * height > maxPixels) {
    const scale = Math.sqrt(maxPixels / (width * height));
    width = Math.max(512, Math.floor(width * scale / 8) * 8);
    height = Math.max(512, Math.floor(height * scale / 8) * 8);
  }
  return { width, height };
}

/**
 * 本地 SDXL + IP-Adapter 生成（不调用云端 API）。
 * 仅接受本机真实参考图；返回 {ok,path,meta} 或 {ok:false,error}。
 */
export async function generateImage(prompt, options = {}) {
  if (!available()) return { ok: false, error: '本地 SDXL/IP-Adapter 未就绪', code: 'LOCAL_SDXL_UNAVAILABLE' };
  const referenceFiles = (Array.isArray(options.referenceFiles) ? options.referenceFiles : [])
    .map((file) => String(file)).filter((file) => file && fs.existsSync(file));
  if (!referenceFiles.length) return { ok: false, error: '本地 SDXL 需要本角色参考图；不会无参考生成', code: 'REFERENCE_REQUIRED' };
  const { width, height } = parseSize(options.size || '832*1216');
  const seed = Number.isFinite(Number(options.seed)) && Number(options.seed) > 0
    ? Number(options.seed)
    : Math.floor(Math.random() * 2 ** 31);
  const request = {
    persona: options.persona || (/feiyu|大肥鱼/i.test(referenceFiles[0]) ? 'feiyu' : 'lingling'),
    scene: options.scene === undefined ? undefined : String(options.scene),
    composition: options.composition || 'auto',
    references: [...new Set(referenceFiles)].slice(0, 2),
    prompt: String(prompt),
    negative: String(options.negative || ''),
    width, height,
    steps: Number(options.steps || 28),
    cfg: Number(options.cfg || 5.0),
    seed,
    reference: referenceFiles[0],
    ip_scale: Number(options.ipScale || 0.5),
    ip_weight: 'ip-adapter-plus-face_sdxl_vit-h.safetensors',
    mode: options.mode === 'txt2img' ? 'txt2img' : 'img2img',
    strength: Number(options.strength || 0.35),
    ref_fit: options.refFit === 'fit' ? 'fit' : 'pad',
    out: path.join(OUTPUT_DIR, `local-${crypto.randomBytes(6).toString('hex')}.png`),
  };
  return withGlobalLock(async () => {
  fs.mkdirSync(REQUEST_DIR, { recursive: true });
  const requestFile = path.join(REQUEST_DIR, `req-${crypto.randomBytes(6).toString('hex')}.json`);
  fs.writeFileSync(requestFile, JSON.stringify(request, null, 2));
  try {
    const { stdout, stderr } = await execFileAsync(PYTHON, [RUNNER, '--request', requestFile], {
      timeout: 240000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    });
    const line = String(stdout || '').split(/\r?\n/).reverse().find((row) => row.startsWith('RESULT '));
    if (!line) return { ok: false, error: '本地 SDXL 没有返回 RESULT', code: 'LOCAL_SDXL_BAD_OUTPUT', stderr: String(stderr || '').slice(0, 500) };
    const meta = JSON.parse(line.slice(7));
    if (!meta.path || !fs.existsSync(meta.path)) return { ok: false, error: '本地 SDXL 输出文件不存在', code: 'LOCAL_SDXL_NO_FILE' };
    return { ok: true, path: meta.path, meta };
  } catch (error) {
    return { ok: false, error: String(error?.message || error), code: 'LOCAL_SDXL_FAILED' };
  } finally {
    try { fs.unlinkSync(requestFile); } catch {}
  }
  });
}

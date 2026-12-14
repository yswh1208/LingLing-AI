import {assetMatchesPersona} from './persona-policy.js';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..');
const DIR = path.join(ROOT, 'state', 'assets');
const FILE = path.join(DIR, 'index.json');

// 素材来源类型：区分"她生成的生活配图"和"用户导入/外部素材"
export const KINDS = ['role_life_photo', 'user_imported', 'qzone_album', 'external_cover'];
// 可用范围：默认只允许发到主人私聊
export const SCOPES = ['owner_private','public_role'];
export const PERSONAS = ['lingling','feiyu','xiayizhou'];

const ALLOWED_ROOTS = [
  path.join(ROOT, 'state', 'album', 'images'),
  path.join(ROOT, 'state', 'leisure', 'media'),
  path.join(ROOT, 'state', 'assets', 'imported')
];

function ensure() { fs.mkdirSync(DIR, { recursive: true }); }
function readAll() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { assets: [] }; } }
function writeAll(data) {
  ensure();
  const tmp = FILE + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, FILE);
}

export function allowedRoots() { return ALLOWED_ROOTS.slice(); }

// 校验路径必须在白名单目录内，防止"发图"变成"任意文件外泄"
export function isPathAllowed(p) {
  let abs;try{abs=fs.realpathSync(path.resolve(p));}catch{return false;}
  return ALLOWED_ROOTS.some(root=>{let base;try{base=fs.realpathSync(root);}catch{return false;}return abs===base||abs.startsWith(base+path.sep);});
}

export function registerAsset(input = {}) {
  const abs = path.resolve(String(input.path || ''));
  if (!fs.existsSync(abs)) throw new Error('文件不存在：' + abs);
  if (!isPathAllowed(abs)) throw new Error('文件不在允许的素材目录内');
  const st = fs.statSync(abs);
  if (!st.isFile()) throw new Error('不是文件');
  if (st.size > 12 * 1024 * 1024) throw new Error('图片过大（>12MB）');

  const data = readAll();
  // 同一路径不重复登记
  const exist = data.assets.find((a) => path.resolve(a.path) === abs);
  if (exist) return exist;

  const asset = {
    imageId: 'as_' + crypto.randomBytes(6).toString('hex'),
    kind: KINDS.includes(input.kind) ? input.kind : 'role_life_photo',
    scope: SCOPES.includes(input.scope) ? input.scope : 'owner_private',
    visibility: input.visibility === 'public_role' || input.scope === 'public_role' ? 'public_role' : 'owner_private',
    persona: PERSONAS.includes(input.persona) ? input.persona : null,
    path: abs,
    bytes: st.size,
    description: String(input.description || '').slice(0, 200),
    eventId: input.eventId || null,
    source: input.source || null,
    identityReview: input.identityReview || null,
    createdAt: new Date().toISOString()
  };
  data.assets.push(asset);
  writeAll(data);
  return asset;
}

function visibilityOf(a) { return a.visibility || (a.scope === 'public_role' ? 'public_role' : 'owner_private'); }
function personaOf(a) { return a.persona || null; }

// 好友可见列表：只返回公开且同角色的图，且不泄露本地路径
export function listPublicAssets(persona, limit = 10) {
  return readAll().assets
    .filter((a) => visibilityOf(a) === 'public_role' && assetMatchesPersona(a,persona))
    .slice(-Math.max(1, limit))
    .reverse()
    .map((a) => ({ imageId: a.imageId, description: a.description, persona: personaOf(a), createdAt: a.createdAt }));
}

export function setVisibility(imageId, { visibility, persona } = {}) {
  const data = readAll();
  const a = data.assets.find((x) => x.imageId === imageId);
  if (!a) return null;
  if (visibility === 'public_role' || visibility === 'owner_private') { a.visibility = visibility; a.scope = visibility; }
  if (persona === null || PERSONAS.includes(persona)) a.persona = persona;
  writeAll(data);
  return a;
}

export function getAsset(imageId) {
  return readAll().assets.find((a) => a.imageId === imageId) ?? null;
}

export function listAssets({ kind = null, eventId = null, limit = 20 } = {}) {
  let list = readAll().assets;
  if (kind) list = list.filter((a) => a.kind === kind);
  if (eventId) list = list.filter((a) => a.eventId === eventId);
  return list.slice(-Math.max(1, limit)).reverse();
}

// 发送前的最终解析：ID → 文件，逐个校验来源与权限
export function resolveForSend(imageId, { purpose = 'owner_private', audience = 'owner', persona = null } = {}) {
  const asset = getAsset(imageId);
  if (!asset) throw new Error('找不到这个图片 ID');
  // 只要调用方声明了角色（群里发图、好友发图、按角色取图），就必须归属一致，
  // 不能因为 audience=owner 就跳过归属校验——否则可以借别的角色的公开图。
  if (persona && !assetMatchesPersona(asset, persona)) throw new Error('这张图未明确归属当前角色，不能借用其他角色或未标注的人物图片');
  if (audience === 'friend') {
    if (visibilityOf(asset) !== 'public_role') throw new Error('这张图不对外公开');
  }
  if(purpose==='public'&&asset.scope!=='public_role')throw new Error('这张图仅供私聊，未获公开发布权限');
  if(purpose!=='public'&&!SCOPES.includes(asset.scope))throw new Error('该图片不允许发送');
  if (!fs.existsSync(asset.path)) throw new Error('图片文件已不存在：' + path.basename(asset.path));
  if (!isPathAllowed(asset.path)) throw new Error('图片路径越界，已拒绝');
  const st=fs.statSync(asset.path);if(!st.isFile()||st.size>12*1024*1024)throw Error('图片文件无效或超过12MB');
  return {...asset,path:fs.realpathSync(asset.path)};
}

export function attachEvent(imageId, eventId) {
  const data = readAll();
  const a = data.assets.find((x) => x.imageId === imageId);
  if (!a) return null;
  a.eventId = eventId;
  writeAll(data);
  return a;
}

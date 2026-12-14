/**
 * 角色生图工作室：分角色素材库与参考组合（本地适配 v1，2026-11-01）
 *
 * 只做三件事：
 *   1. 按角色管理人物/服饰/场景/道具（entry.json + 图片，格式沿用 dsh-image-studio）；
 *   2. 按条目名/id 组合出场景文字与参考图文件列表；
 *   3. 把参考图交给现有 album/service.generate（不新建生成链路）。
 *
 * 数据根：state/studio/<role>/library/{characters,outfits,scenes,props}
 * 三人严格分开；夏以昼的原始多角度图放在 characters/xiayizhou/，不做任何替换。
 * 没有该角色的素材时返回空/未找到，不跨角色回退。
 */
import fs from 'node:fs';
import path from 'node:path';

export const CATEGORIES = ['characters', 'outfits', 'scenes', 'props'];
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const ROLE_SET = new Set(['lingling', 'feiyu', 'xiayizhou']);

export function studioRoot(root, role) {
  if (!ROLE_SET.has(role)) throw new Error('未知角色');
  return path.join(root, 'state', 'studio', role);
}
export function libraryDir(root, role, category) {
  if (!CATEGORIES.includes(category)) throw new Error('未知素材库');
  return path.join(studioRoot(root, role), 'library', category);
}
function isImage(file) {
  return IMAGE_EXT.has(path.extname(file).toLowerCase());
}
function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function listEntries(root, role, category) {
  const dir = libraryDir(root, role, category);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const roleBase = fs.realpathSync(studioRoot(root, role));
  const inside = file => {
    const rel = path.relative(roleBase, fs.realpathSync(file));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = path.join(dir, entry.name);
    if (!inside(folder)) continue;
    const meta = readJson(path.join(folder, 'entry.json'), {});
    const images = fs.readdirSync(folder).filter(isImage).sort().map((file) => path.join(folder, file)).filter(file => fs.statSync(file).isFile() && inside(file));
    if (!images.length && !meta.description) continue;
    out.push({
      category,
      id: entry.name,
      name: String(meta.name || entry.name).slice(0, 80),
      aliases: Array.isArray(meta.aliases) ? meta.aliases.map(String).slice(0, 20) : [],
      tags: Array.isArray(meta.tags) ? meta.tags.map(String).slice(0, 20) : [],
      description: String(meta.description || '').slice(0, 2000),
      persona: String(meta.persona || '').slice(0, 2000),
      traits: Array.isArray(meta.traits) ? meta.traits.map(String).slice(0, 20) : [],
      defaultOutfit: String(meta.defaultOutfit || '').slice(0, 80),
      situationOutfits: meta.situationOutfits && typeof meta.situationOutfits === 'object' ? meta.situationOutfits : {},
      images,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

export function findEntry(root, role, category, needle) {
  const query = String(needle || '').trim().toLowerCase();
  if (!query) return null;
  const entries = listEntries(root, role, category);
  return entries.find((entry) => entry.id.toLowerCase() === query)
    || entries.find((entry) => entry.name.toLowerCase() === query)
    || entries.find((entry) => entry.aliases.some((alias) => String(alias).toLowerCase() === query))
    || entries.find((entry) => entry.name.toLowerCase().includes(query))
    || null;
}

function resolveMany(root, role, category, values) {
  const found = [];
  const missing = [];
  for (const value of Array.isArray(values) ? values : []) {
    const entry = findEntry(root, role, category, value);
    if (entry) found.push(entry);
    else missing.push(String(value));
  }
  return { found, missing };
}

export function compose(root, role, selection = {}) {  const characters = resolveMany(root, role, 'characters', selection.characters);
  const outfits = resolveMany(root, role, 'outfits', selection.outfits);
  const scenes = selection.scene ? resolveMany(root, role, 'scenes', [selection.scene]) : { found: [], missing: [] };
  const props = resolveMany(root, role, 'props', selection.props);
  const sceneEntry = scenes.found[0] || null;

  const lines = [];
  for (const character of characters.found) {
    lines.push(`${character.name}：${character.description || '（无外观描述）'}`);
    if (character.traits.length) lines.push(`神态/小动作：${character.traits.join('、')}`);
  }
  for (const outfit of outfits.found) lines.push(`穿着「${outfit.name}」：${outfit.description || '（无描述）'}`);
  if (sceneEntry) lines.push(`场景「${sceneEntry.name}」：${sceneEntry.description || '（无描述）'}`);
  for (const prop of props.found) lines.push(`道具「${prop.name}」：${prop.description || '（无描述）'}`);
  if (selection.situation) lines.push(`情境：${String(selection.situation).slice(0, 80)}`);
  if (selection.expression) lines.push(`神态：${String(selection.expression).slice(0, 80)}`);
  if (selection.pose) lines.push(`动作：${String(selection.pose).slice(0, 80)}`);
  if (selection.light) lines.push(`光线：${String(selection.light).slice(0, 80)}`);

  const referenceFiles = [];
  for (const entry of [...characters.found, ...outfits.found, ...(sceneEntry ? [sceneEntry] : []), ...props.found]) {
    for (const image of entry.images) {
      if (!referenceFiles.includes(image)) referenceFiles.push(image);
      if (referenceFiles.length >= 8) break;
    }
    if (referenceFiles.length >= 8) break;
  }
  return {
    ok: lines.length > 0,
    role,
    scene: lines.join('；'),
    referenceFiles,
    referenceIds: [...characters.found, ...outfits.found, ...(sceneEntry ? [sceneEntry] : []), ...props.found].map((entry) => `${entry.category}:${entry.id}`),
    entries: { characters: characters.found, outfits: outfits.found, scenes: sceneEntry ? [sceneEntry] : [], props: props.found },
    missing: [...characters.missing, ...outfits.missing, ...scenes.missing, ...props.missing],
  };
}

/** 把 "characters:xiayizhou" 这类引用 ID 解析成该角色自己的参考图文件；不跨角色。 */
export function referenceFilesForIds(root, role, ids) {
  const out = [];
  for (const raw of Array.isArray(ids) ? ids : []) {
    const [category, entryId] = String(raw).split(':');
    if (!CATEGORIES.includes(category) || !entryId) continue;
    const entry = listEntries(root, role, category).find(item => item.id === entryId);
    if (!entry) continue;
    for (const image of entry.images) {
      if (!out.includes(image)) out.push(image);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

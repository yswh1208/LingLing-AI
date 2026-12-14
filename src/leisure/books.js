import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { LEISURE_DIR, ensureDir } from './paths.js';
import { loadShelf, saveShelf, loadProgress, saveProgress, newId, bookmark } from './store.js';

const BOOKS_DIR = path.join(LEISURE_DIR, 'books');
const INBOX_DIR = path.join(BOOKS_DIR, 'inbox');

const CHAPTER_RE = /^(?:\s*)(?:第[零一二三四五六七八九十百千两0-9]{1,8}[章节回卷篇幕]|Chapter\s+\d+|CHAPTER\s+\d+|楔子|序章|序言|引子|尾声|后记|番外)/m;

export function inboxDir() { ensureDir(INBOX_DIR); return INBOX_DIR; }

function decodeText(buf) {
  // 先按 UTF-8 严格解码；失败则退到 GBK（中文 TXT 常见）。
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gbk').decode(buf); } catch { return buf.toString('utf8'); }
  }
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|br|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function htmlToTitle(name) {
  const raw = path.basename(name).replace(/\.(x?html?|htm)$/i, '');
  return raw.replace(/[_]+/g, ' ').trim() || '未命名章节';
}

// ---- 极简 ZIP 读取（EPUB 就是 zip，不引入新依赖）----
function findEocd(buf) {
  const sig = 0x06054b50;
  const start = Math.max(0, buf.length - 66560);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === sig) return i;
  }
  return -1;
}

export function listZipEntries(buf) {
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('不是有效的 ZIP/EPUB 文件（找不到中央目录）');
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    entries.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function readZipEntry(buf, entry) {
  const off = entry.localOff;
  if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error('ZIP 本地头损坏: ' + entry.name);
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const data = buf.subarray(dataStart, dataStart + entry.compSize);
  if (entry.method === 0) return Buffer.from(data);
  if (entry.method === 8) return zlib.inflateRawSync(data);
  throw new Error('不支持的 ZIP 压缩方式: ' + entry.method);
}

function parseEpub(buf) {
  const entries = listZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  const container = byName.get('META-INF/container.xml');
  if (!container) throw new Error('EPUB 缺少 META-INF/container.xml');
  const containerXml = readZipEntry(buf, container).toString('utf8');
  const opfPath = /full-path="([^"]+)"/i.exec(containerXml)?.[1];
  if (!opfPath) throw new Error('EPUB 无法定位 OPF 文件');
  const opf = byName.get(opfPath);
  if (!opf) throw new Error('EPUB 缺少 OPF: ' + opfPath);
  const opfXml = readZipEntry(buf, opf).toString('utf8');
  const baseDir = path.posix.dirname(opfPath);

  const manifest = new Map();
  for (const m of opfXml.matchAll(/<item\b[^>]*>/gi)) {
    const tag = m[0];
    const id = /id="([^"]+)"/i.exec(tag)?.[1];
    const href = /href="([^"]+)"/i.exec(tag)?.[1];
    if (id && href) manifest.set(id, normalizeZipPath(baseDir, href));
  }
  const spine = [];
  for (const m of opfXml.matchAll(/<itemref\b[^>]*idref="([^"]+)"[^>]*>/gi)) {
    const p = manifest.get(m[1]);
    if (p) spine.push(p);
  }
  const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
  const chapters = [];
  for (const p of spine) {
    const entry = byName.get(p);
    if (!entry) continue;
    const raw = readZipEntry(buf, entry).toString('utf8');
    const h = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(raw)?.[1];
    const heading = h ? stripHtml(h).slice(0, 40) : htmlToTitle(p);
    const text = stripHtml(raw);
    if (text.length < 40) continue;
    chapters.push({ title: heading || htmlToTitle(p), text });
  }
  return { title: titleMatch ? stripHtml(titleMatch[1]) : '', chapters };
}

function normalizeZipPath(baseDir, href) {
  const cleaned = href.replace(/^\.\//, '');
  if (/^[a-z]+:\/\//i.test(cleaned)) return cleaned;
  const joined = baseDir && baseDir !== '.' ? path.posix.join(baseDir, cleaned) : cleaned;
  return joined.replace(/\\/g, '/');
}

export function splitChapters(text, targetChars = 3000) {
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const marks = [];
  let cursor = 0;
  for (const line of lines) {
    if (CHAPTER_RE.test(line.trim()) && line.trim().length <= 60) marks.push({ at: cursor, title: line.trim() });
    cursor += line.length + 1;
  }
  if (marks.length < 2) {
    // 没有章节标记：按长度切片，保证每片不空
    const out = [];
    for (let i = 0; i < normalized.length; i += targetChars) {
      out.push({ title: '第 ' + (out.length + 1) + ' 段', text: normalized.slice(i, i + targetChars) });
    }
    return out;
  }
  const out = [];
  marks.forEach((m, idx) => {
    const end = idx + 1 < marks.length ? marks[idx + 1].at : normalized.length;
    const body = normalized.slice(m.at, end).trim();
    if (body) out.push({ title: m.title, text: body });
  });
  return out;
}

export function importBook(filePath) {
  ensureDir(BOOKS_DIR);
  const abs = path.resolve(filePath);
  const buf = fs.readFileSync(abs);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const ext = path.extname(abs).toLowerCase();
  let title = path.basename(abs, ext);
  let chapters;

  if (ext === '.epub') {
    const parsed = parseEpub(buf);
    title = parsed.title || title;
    chapters = parsed.chapters;
  } else if (ext === '.txt') {
    chapters = splitChapters(decodeText(buf));
  } else {
    throw new Error('只支持 .txt 与 .epub：' + ext);
  }
  if (!chapters.length) throw new Error('解析后没有可读正文');

  const id = newId();
  const dir = path.join(BOOKS_DIR, id);
  ensureDir(dir);
  const meta = {
    id, title, format: ext.replace('.', ''), sha256,
    importedAt: new Date().toISOString(),
    chapterCount: chapters.length,
    chars: chapters.reduce((n, c) => n + c.text.length, 0),
    chapters: chapters.map((c, i) => ({ i, title: c.title, chars: c.text.length }))
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  fs.writeFileSync(path.join(dir, 'text.json'), JSON.stringify(chapters.map((c) => c.text)), 'utf8');

  const shelf = loadShelf();
  shelf.books = (shelf.books ?? []).filter((b) => b.id !== id);
  shelf.books.push({ id, title, format: meta.format, chars: meta.chars, chapterCount: meta.chapterCount, importedAt: meta.importedAt, sha256 });
  saveShelf(shelf);
  return { ...meta, path: dir };
}

export function listBooks() {
  const shelf = loadShelf();
  const progress = loadProgress();
  return (shelf.books ?? []).map((b) => ({
    ...b,
    progress: bookmark(progress,b.id) ? {
      chapter:bookmark(progress,b.id).chapter, charOffset:bookmark(progress,b.id).charOffset,
      updatedAt:bookmark(progress,b.id).updatedAt, finished:bookmark(progress,b.id).chapter>=b.chapterCount
    } : null
  }));
}

function loadBookText(bookId) {
  const dir = path.join(BOOKS_DIR, bookId);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const chapters = JSON.parse(fs.readFileSync(path.join(dir, 'text.json'), 'utf8'));
  return { dir, meta, chapters };
}

export function verifyVersion(bookId) {
  const { meta } = loadBookText(bookId);
  const shelf = loadShelf();
  const entry = (shelf.books ?? []).find((b) => b.id === bookId);
  if (!entry) return { ok: false, reason: '书架里没有这本书' };
  if (entry.sha256 && meta.sha256 && entry.sha256 !== meta.sha256) {
    return { ok: false, reason: '书籍版本与书架记录不一致（可能被替换过）', expected: entry.sha256, actual: meta.sha256 };
  }
  return { ok: true };
}

export function pickCurrentBook() {
  const progress = loadProgress();
  const books = listBooks();
  if (progress?.bookId && books.some((b) => b.id === progress.bookId)) return progress.bookId;
  return books[0]?.id ?? null;
}

// 只取当前进度之后的一段正文；不预先读取后文。
export function readNext(maxChars = 3000, bookId = null) {
  const id = bookId ?? pickCurrentBook();
  if (!id) return { ok: false, reason: '书架是空的，先导入一本书' };
  const { meta, chapters } = loadBookText(id);
  const progress = bookmark(loadProgress(),id);
  let chapter = 0;
  let offset = 0;
  if (progress && progress.bookId === id) { chapter = progress.chapter ?? 0; offset = progress.charOffset ?? 0; }

  let remaining = Math.max(200, Math.min(6000, maxChars));
  const parts = [];
  let curChapter = chapter;
  let curOffset = offset;
  while (remaining > 0 && curChapter < chapters.length) {
    const text = chapters[curChapter] ?? '';
    if (curOffset >= text.length) { curChapter += 1; curOffset = 0; continue; }
    let slice = text.slice(curOffset, curOffset + remaining);
    // A soft boundary avoids breaking a sentence, without skipping any text.
    const truncated=curOffset+slice.length<text.length;
    if(truncated){
      const tail=slice.slice(-Math.min(200,Math.floor(slice.length*0.25)));
      const end=[...tail.matchAll(/[。！？!?…\n]|[.](?=\s)/gu)].at(-1);
      if(end)slice=slice.slice(0,slice.length-tail.length+end.index+1);
      if(/[\uD800-\uDBFF]$/.test(slice))slice=slice.slice(0,-1);
      if(!slice)break;
    }
    parts.push(slice);
    remaining -= slice.length;
    curOffset += slice.length;
    if (curOffset >= text.length) { curChapter += 1; curOffset = 0; }
    if(truncated)break;
  }
  const body = parts.join('\n\n');
  if (!body) return { ok: false, reason: '已经读到最后一页了', bookId: id, title: meta.title, finished: true };
  return {
    ok: true, bookId: id, title: meta.title,
    from: { chapter, charOffset: offset },
    to: { chapter: curChapter, charOffset: curOffset },
    chapterTitle: meta.chapters?.[chapter]?.title ?? '',
    endChapterTitle: meta.chapters?.[curOffset ? curChapter : curChapter-1]?.title ?? '',
    finished: curChapter>=chapters.length,
    chars: body.length, text: body
  };
}

export function commitRead(bookId, to) {
  saveProgress({ bookId, chapter: to.chapter, charOffset: to.charOffset, updatedAt: new Date().toISOString() });
}

export function readAvailable(maxChars) {
  const current=readNext(maxChars);
  if(current.ok || !current.finished)return current;
  for(const b of listBooks()){
    if(b.id===current.bookId || b.progress?.finished)continue;
    const next=readNext(maxChars,b.id);
    if(next.ok)return next;
  }
  return {...current,reason:'书架上的书都读完了，保留各自书签，等新书。'};
}

export function setProgress(bookId, chapter, charOffset = 0) {
  saveProgress({ bookId, chapter: Math.max(0, chapter | 0), charOffset: Math.max(0, charOffset | 0), updatedAt: new Date().toISOString() });
}

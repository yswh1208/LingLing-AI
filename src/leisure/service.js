import {pluginVideo,pluginReaderEnabled} from './plugin-reader.js';
import path from 'node:path';
import fs from 'node:fs';
import { LEISURE_DIR } from './paths.js';
import * as store from './store.js';
import * as books from './books.js';
import * as video from './video.js';
import * as scheduler from './scheduler.js';

export function status() {
  const profile = store.loadProfile();
  const plan = scheduler.getOrCreatePlan(profile);
  const due = scheduler.dueSlot(plan, new Date(), profile);
  const shelf = books.listBooks();
  const progress = store.loadProgress();
  return {
    ok: true,
    enabled: profile.enabled,
    paused: profile.paused,
    interests: profile.interests,
    quota: profile.quota,
    plan: {
      date: plan.date,
      slots: plan.slots.map((s) => ({ id: s.id, at: s.at, kind: s.kind, done: scheduler.hasCompleted(plan, s.id) })),
      failures: plan.failures,
      nextAllowedAt: plan.nextAllowedAt
    },
    due,
    shelf,
    progress,
    recentMedia: store.recentMedia(5),
    recentNotes: store.recentNotes(5)
  };
}

export function pause(reason = '') {
  const p = store.saveProfile({ paused: true, pauseReason: reason });
  return { ok: true, paused: p.paused };
}

export function resume() {
  const p = store.saveProfile({ paused: false, pauseReason: '' });
  return { ok: true, paused: p.paused };
}

export function setEnabled(enabled) {
  const p = store.saveProfile({ enabled: !!enabled });
  return { ok: true, enabled: p.enabled };
}

export function importBook(fileOrPath) {
  const inbox = books.inboxDir();
  let target = fileOrPath;
  if (!path.isAbsolute(target)) target = path.join(inbox, fileOrPath);
  const resolved = path.resolve(target);
  // 只允许从 inbox 或 leisure 目录导入，避免读取用户电脑里的无关文件
  if (!resolved.startsWith(path.resolve(inbox)) && !resolved.startsWith(path.resolve(LEISURE_DIR))) {
    return { ok: false, error: '只允许从 state/leisure/books/inbox/ 导入书籍' };
  }
  if (!fs.existsSync(resolved)) return { ok: false, error: '文件不存在：' + resolved };
  const info = books.importBook(resolved);
  return { ok: true, book: info };
}

export function setBookProgress(bookId, chapter, charOffset = 0) {
  books.setProgress(bookId, chapter, charOffset);
  return { ok: true };
}

export function readNovel(maxChars = 3000) {
  const slot = { kind: 'novel' };
  const result = books.readAvailable(maxChars);
  if (!result.ok) return result;
  books.commitRead(result.bookId, result.to);
  store.addMediaRecord({
    kind: 'novel', source: 'shelf', title: result.title, bookId: result.bookId,
    range: [result.chapterTitle,result.endChapterTitle].filter((x,i,a)=>x&&a.indexOf(x)===i).join(' → '), chars: result.chars,
    evidence: { kind: 'full_text', chars: result.chars,from:result.from,to:result.to }
  });
  return { ...result, slot };
}

export function note(kind, text) {
  if (!text || !String(text).trim()) return { ok: false, error: '内容为空' };
  store.addNote({ kind: kind || 'feeling', text: String(text).slice(0, 1000), bookId: store.loadProgress()?.bookId ?? null });
  return { ok: true };
}

export async function watchVideo(url, opts = {}) {
  const info = video.parseVideoUrl(url);
  if (info.platform === 'invalid') return { ok: false, error: '不是有效的视频链接' };

  let data;
  try {
    data = info.platform === 'bilibili' ? await (pluginReaderEnabled() ? pluginVideo(url) : video.fetchBilibili(url))
      : info.platform === 'subtitle-file' ? await video.fetchSubtitleFile(info.url)
      : null;
  } catch (error) {
    store.addMediaRecord({ kind: 'video', source: info.platform, url, ok: false, error: String(error.message || error) });
    return { ok: false, error: String(error.message || error) };
  }
  if (!data) {
    return { ok: false, error: '暂不支持该来源（目前支持 B 站视频链接与 .srt/.vtt 字幕文件）' };
  }

  const cues = data.cues ?? [];
  if (!cues.length) {
    store.addMediaRecord({
      kind: 'video', source: data.platform, url, title: data.title, ok: false,
      error: data.subtitleError || '没有可用字幕（可能需要登录或该视频未开放字幕）'
    });
    return {
      ok: false,
      error: data.subtitleError || '这个视频没有可读取的字幕，无法基于真实内容观看',
      title: data.title,
      platform: data.platform
    };
  }

  const startIndex = opts.startIndex ?? 0;
  if(!Number.isSafeInteger(startIndex)||startIndex<0||startIndex>=cues.length)
    return {ok:false,error:'已到字幕末尾或起始位置无效，不重复登记观看记录。'};
  const slice = video.sliceCues(cues, startIndex, opts.maxChars ?? 600);
  if (data.source === 'dsh-bili-scroll') slice.range = null; // plugin supplies full text without cue times
  const cover = data.platform === 'bilibili' ? await video.saveCover(data.cover, data.bvid + '-' + Date.now()) : null;

  const record = {
    kind: 'video', source: data.platform, url, bvid:data.bvid, title: data.title, owner: data.owner,
    range: slice.range, chars: slice.chars, evidence: { kind: 'subtitle', source: data.subtitleSource, cues: cues.length,
      startIndex, nextIndex:slice.nextIndex,complete:startIndex===0 && slice.nextIndex===cues.length,cover: cover?.path ?? null },
    nextIndex: slice.nextIndex
  };
  store.addMediaRecord(record);

  return {
    ok: true, title: data.title, platform: data.platform, owner: data.owner, durationSec: data.durationSec,
    evidence: record.evidence, range: slice.range, text: slice.text,
    nextIndex: slice.nextIndex, hasMore: slice.nextIndex < cues.length,
    coverPath: cover?.path ?? null,
    note: '以上是真实字幕内容；没读到的部分没有编造。'
  };
}

export function recentActivities(limit = 10) {
  return { ok: true, media: store.recentMedia(limit), notes: store.recentNotes(limit) };
}

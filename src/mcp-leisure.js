import fs from 'node:fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import {fileURLToPath} from 'node:url';
import {routeLeisureTool} from './leisure/role-tools.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as service from './leisure/service.js';
import * as store from './leisure/store.js';
import * as scheduler from './leisure/scheduler.js';
import * as books from './leisure/books.js';
import { discoverVideos } from './leisure/video.js';
import path from 'node:path';
const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
import { listAssets } from './assets/store.js';
import { recentEvents } from './events/store.js';
import { fetchTopComments, bvidOf as commentBvid, recentCommentReads, pickStyleSamples } from './leisure/comments.js';
function readPreferences() {
  try { return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'state', 'leisure', 'preferences.json'), 'utf8')); }
  catch { return { keywords: ['猫', '日常'] }; }
}
function pickPreferenceKeyword() {
  const list = readPreferences().keywords || [];
  return list.length ? list[Math.floor(Math.random() * list.length)] : '日常';
}

async function autoLearnComments(url, title) {
  // 看完视频顺带学一次说话方式；同一视频只学一次，失败不影响观看结果
  try {
    const bvid = commentBvid(url);
    if (!bvid) return null;
    const seen = recentCommentReads(200).some((r) => r.bvid === bvid);
    if (seen) return { skipped: true, bvid };
    const out = await fetchTopComments(bvid, { limit: 15 });
    const samples = pickStyleSamples(out.comments, { max: 3 });
    const added = samples.length ? addStyleSamples(samples, { bvid, title: title || out.title }) : [];
    return { bvid, read: out.count, samples: samples.length, saved: added.map((x) => x.text) };
  } catch (e) { return { error: String(e?.message ?? e).slice(0, 120) }; }
}

import { addEntry as addGlossaryEntry, listEntries as listGlossary, updateEntry as updateGlossary, removeEntry as removeGlossary } from './leisure/glossary.js';
import { addSamples as addStyleSamples, listEntries as listStyleEntries, updateEntry as updateStyleEntry, removeEntry as removeStyleEntry } from './leisure/style.js';
import { loadVideoConfig, saveVideoConfig } from './leisure/video-config.js';


// ── 桥接内部 API（发图/分享视频需要会话身份）──
function bridgeConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'config.json'), 'utf8')); } catch { return {}; }
}
function bridgeBase() {
  const port = Number(bridgeConfig().consolePort) || 3100;
  return 'http://127.0.0.1:' + port;
}
function consoleToken() {
  try {
    const c = bridgeConfig();
    if (c.consoleToken) return String(c.consoleToken);
  } catch {}
  try { return fs.readFileSync(path.join(REPO_ROOT, 'state', 'console-token'), 'utf8').trim(); } catch { return ''; }
}
function ownerKey() {
  if(toolContext.getStore()?.key)return toolContext.getStore().key;
  const qq = bridgeConfig().ownerQQ;
  return qq ? 'private:' + String(qq) : '';
}
async function bridgeApi(pathname, body, agentToken) {
  const res = await fetch(bridgeBase() + pathname, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agent-token': agentToken || '',
      'x-console-token': consoleToken()
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

const server = new McpServer({ name: 'leisure', version: '1.0.0' });
const toolContext=new AsyncLocalStorage();
const localTools=new Map();
export async function invokeLocalLeisure(name,args){
  const handler=localTools.get(name);if(!handler)throw Error('未知休闲工具');
  return toolContext.run({key:args.key},()=>handler(args));
}
const register=server.tool.bind(server);
server.tool=(name,description,schema,handler)=>{
  localTools.set(name,handler);
  return register(name,description+' 仅操作当前账号自己的库；必须带本轮key/token。',{
    ...schema,key:z.string().min(1),token:z.string().min(1)
  },async args=>{try{return await routeLeisureTool(REPO_ROOT,name,args)}catch(e){return {isError:true,content:[{type:'text',text:String(e.message)}]}}});
};

const text = (value) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
const fail = (message) => ({ content: [{ type: 'text', text: String(message) }], isError: true });

server.tool(
  'leisure_status',
  '查看当前角色自己的休闲状态：开关、是否暂停、今天计划、书架与阅读进度、最近看的视频和笔记。不涉及任何主人隐私数据。',
  {},
  async () => text(service.status())
);

server.tool(
  'leisure_find_video',
  '在 B 站按关键词搜索真实视频，返回 bvid、标题、时长、播放量。用于自己挑一个想看的短视频；只返回公开搜索结果的元数据，不代表已经看过内容。',
  {
    keyword: z.string().optional().describe('兴趣关键词（不填则按当前角色自己的喜好随机挑一个）'),
    limit: z.number().int().min(1).max(10).optional()
  },
  async ({ keyword, limit }) => {
    try {
      const q = keyword || pickPreferenceKeyword();
      const found = await discoverVideos(q, limit ?? 6);
      return text({ ok: found.videos.length > 0, keyword: q, pickedByPreference: !keyword, count: found.videos.length, source: found.source, note: found.note ?? '', videos: found.videos });
    } catch (error) {
      return fail('搜索失败：' + (error?.message ?? error));
    }
  }
);

server.tool(
  'leisure_watch_video',
  '真正读取一个视频的字幕内容（当前支持 B 站视频链接或 .srt/.vtt 字幕文件），返回实际字幕片段与时间范围，并在证据可用时附带封面图。读不到字幕会明确失败，不会假装看过。',
  {
    url: z.string().describe('B 站视频链接（含 BV 号）或字幕文件直链'),
    maxChars: z.number().int().min(200).max(1500).optional(),
    startIndex: z.number().int().min(0).optional()
  },
  async ({ url, maxChars, startIndex }) => {
    const result = await service.watchVideo(url, { maxChars, startIndex });
    if (!result.ok) return fail(result.error);
    const learned = await autoLearnComments(url, result.title);
    const content = [{ type: 'text', text: JSON.stringify({
      title: result.title, platform: result.platform, owner: result.owner,
      range: result.range, evidence: result.evidence, hasMore: result.hasMore, nextIndex: result.nextIndex, learned, text: result.text
    }, null, 2) }];
    if (result.coverPath && fs.existsSync(result.coverPath)) {
      try {
        content.push({ type: 'image', data: fs.readFileSync(result.coverPath).toString('base64'), mimeType: 'image/jpeg' });
      } catch { /* 封面失败不影响字幕结论 */ }
    }
    return { content };
  }
);

server.tool(
  'leisure_read',
  '读取自己书架上当前进度之后的一段正文（默认 3000 字以内），返回章节信息与字数，并自动保存进度。只返回这一段，不提供后文梗概。',
  { maxChars: z.number().int().min(500).max(6000).optional() },
  async ({ maxChars }) => {
    const result = service.readNovel(maxChars ?? 3000);
    if (!result.ok) return fail(result.reason);
    return text({
      ok: true, title: result.title, chapterTitle: result.chapterTitle,
      from: result.from, to: result.to, chars: result.chars, text: result.text
    });
  }
);

server.tool(
  'leisure_note',
  '记录一条阅读/观看笔记。kind=fact 表示原文事实，kind=guess 表示自己的猜测，kind=feeling 表示自己的感受。观点和猜测不会被当成事实。',
  {
    kind: z.enum(['fact', 'guess', 'feeling', 'style']).describe('fact=原文事实 / guess=个人猜测 / feeling=个人感受 / style=学到的说话方式'),
    text: z.string().describe('简短一句话，不要抄大段原文')
  },
  async ({ kind, text: body }) => text(service.note(kind, body))
);

server.tool(
  'leisure_books',
  '查看自己的书架与每本书的阅读进度（章节、字数、更新时间）。',
  {},
  async () => text({ ok: true, books: books.listBooks(), progress: store.loadProgress() })
);

server.tool(
  'leisure_import_book',
  '导入一本书到自己的书架。只接受 state/leisure/books/inbox/ 目录下的 .txt 或 .epub 文件，不能读取主人电脑里的其他文件。',
  { filename: z.string().describe('inbox 目录下的文件名，例如 聊斋志异.txt') },
  async ({ filename }) => {
    const result = service.importBook(filename);
    if (!result.ok) return fail(result.error);
    return text({ ok: true, book: { id: result.book.id, title: result.book.title, chapters: result.book.chapterCount, chars: result.book.chars } });
  }
);

server.tool(
  'leisure_progress',
  '查询或调整阅读进度。只传 bookId 时是查询；同时给 chapter/charOffset 时会把进度跳过去（用于弃书后换书或跳章）。',
  {
    bookId: z.string().optional(),
    chapter: z.number().int().min(0).optional(),
    charOffset: z.number().int().min(0).optional()
  },
  async ({ bookId, chapter, charOffset }) => {
    if (bookId && chapter !== undefined) {
      service.setBookProgress(bookId, chapter, charOffset ?? 0);
      return text({ ok: true, bookId, chapter, charOffset: charOffset ?? 0 });
    }
    return text({ ok: true, progress: store.loadProgress(), shelf: books.listBooks() });
  }
);

server.tool(
  'leisure_next_activity',
  '查看现在是不是该做休闲活动了（按北京时间计划、暂停状态、失败退避）。due=true 时返回这次应该做视频还是读书。',
  {},
  async () => {
    const profile = store.loadProfile();
    const plan = scheduler.getOrCreatePlan(profile);
    return text(scheduler.dueSlot(plan, new Date(), profile));
  }
);

server.tool(
  'leisure_complete_activity',
  '把一次已完成的休闲活动记进今天的完成列表（会按 slotId 去重，重启不会重复做）。activityDone 必须基于真实读取结果。',
  {
    slotId: z.string().describe('leisure_next_activity 返回的 slot.id'),
    summary: z.string().describe('一句话说明这次实际做了什么，例如“读了第 3 章 2600 字”'),
    ok: z.boolean().optional()
  },
  async ({ slotId, summary, ok }) => {
    const profile = store.loadProfile();
    const plan = scheduler.getOrCreatePlan(profile);
    const slot = (plan.slots ?? []).find((s) => s.id === slotId);
    if (!slot) return fail('找不到这个时间点：' + slotId);
    scheduler.completeSlot(plan, slot, { ok: ok !== false, summary });
    scheduler.resetFailures(plan);
    return text({ ok: true, slotId });
  }
);

server.tool(
  'leisure_control',
  '控制休闲模块：pause 暂停、resume 恢复、off 关闭、on 开启。只影响当前角色自己的休闲活动。',
  { action: z.enum(['pause', 'resume', 'off', 'on']) },
  async ({ action }) => {
    if (action === 'pause') return text(service.pause('agent'));
    if (action === 'resume') return text(service.resume());
    if (action === 'off') return text(service.setEnabled(false));
    return text(service.setEnabled(true));
  }
);

server.tool(
  'leisure_recent',
  '查看最近的观看/阅读记录与笔记（真实证据字段：来源、时间范围、取得的内容类型）。',
  { limit: z.number().int().min(1).max(30).optional() },
  async ({ limit }) => text(service.recentActivities(limit ?? 8))
);

server.tool(
  'leisure_video_setup',
  '查看或设置 B 站登录 Cookie（字幕需要登录才稳定）。status 只显示是否已配置；set 时传入 cookie 字符串，本机保存，不会写进聊天或日志。',
  {
    action: z.enum(['status', 'set']).default('status'),
    cookie: z.string().optional().describe('形如 SESSDATA=xxxx; bili_jct=yyyy')
  },
  async ({ action, cookie }) => {
    if (action === 'set') {
      if (!cookie || !/SESSDATA=/i.test(cookie)) return fail('cookie 必须包含 SESSDATA=');
      return text({ ok: true, config: saveVideoConfig({ biliCookie: cookie.trim() }) });
    }
    const cfg = loadVideoConfig();
    return text({ ok: true, biliCookieConfigured: !!cfg.biliCookie, popularFallback: cfg.popularFallback });
  }
);


server.tool(
  'leisure_send_image',
  '把自己相册里的图片作为真正的 QQ 图片发给主人（仅主人私聊）。必须先拿到 imageId（用 leisure_assets 查）。一次一张，可配一句短话。',
  {
    imageId: z.string().describe('素材索引里的 imageId（as_ 开头）'),
    caption: z.string().optional().describe('先发的一句短话，通常一句话'),
    token: z.string().describe('会话令牌（见唤醒提示中的【会话令牌】）')
  },
  async ({ imageId, caption, token }) => {
    try {
      const r = await bridgeApi('/api/socialV2/send-image', { key: ownerKey(), imageId, caption: caption ?? '' }, token);
      return text({ ok: true, messageId: r.messageId, file: r.file });
    } catch (e) { return fail('发图失败：' + (e?.message ?? e)); }
  }
);

server.tool(
  'leisure_assets',
  '列出可发送的素材（相册图、视频封面等），含 imageId、来源类型、内容描述、关联事件。发图前先用这个查 ID。',
  { limit: z.number().int().min(1).max(30).optional(), kind: z.enum(['role_life_photo', 'user_imported', 'qzone_album', 'external_cover']).optional() },
  async ({ limit, kind }) => {
    const list = listAssets({ limit: limit ?? 10, kind: kind ?? null });
    return text({ ok: true, count: list.length, assets: list });
  }
);

server.tool(
  'leisure_share_video',
  '把一个自己真的读过字幕的 B 站视频分享给主人：一句自然感想 + 标题 + 规范链接。没有读过该视频字幕会直接失败（不能编造观看）。同一视频 7 天内不重复分享，除非 force=true。',
  {
    url: z.string().describe('B 站视频链接或 BV 号'),
    note: z.string().describe('一句自己的感想，必须基于实际读到的字幕内容'),
    coverImageId: z.string().optional().describe('可选：视频封面在素材索引里的 imageId'),
    token: z.string().describe('会话令牌'),
    force: z.boolean().optional().describe('主人明确要求再发一次时用 true')
  },
  async ({ url, note, coverImageId, token, force }) => {
    try {
      const r = await bridgeApi('/api/socialV2/share-video', { key: ownerKey(), url, note, coverImageId, force }, token);
      return text({ ok: true, bvid: r.bvid, title: r.title, messageId: r.messageId, coverSent: r.coverSent });
    } catch (e) { return fail('分享失败：' + (e?.message ?? e)); }
  }
);

server.tool(
  'leisure_events',
  '查看最近的角色生活事件（eventId、日期时段、地点、状态、公开摘要、关联图片/说说）。聊天、日记、生图、说说都应以这些事件为准，不要临时另编一套。',
  { limit: z.number().int().min(1).max(20).optional() },
  async ({ limit }) => {
    const list = recentEvents(limit ?? 5);
    return text({ ok: true, count: list.length, events: list });
  }
);


server.tool(
  'leisure_read_comments',
  '读一个 B 站视频的热门评论（默认 10 条）。用来了解网友在讨论什么、在意的点是什么，再决定要不要分享。只能读评论，不能回复或点赞。',
  {
    url: z.string().describe('B 站视频链接或 BV 号'),
    limit: z.number().int().min(1).max(20).optional().describe('取几条，默认 10'),
    mode: z.enum(['style', 'all']).optional().describe('style=只取样说话方式（默认，推荐）；all=原始评论，仅供自己了解氛围，不得当事实引用')
  },
  async ({ url, limit, mode }) => {
    try {
      const bvid = commentBvid(url);
      if (!bvid) return fail('需要一个包含 BV 号的 B 站链接');
      const out = await fetchTopComments(bvid, { limit: limit ?? 10 });
      if ((mode ?? 'style') === 'style') {
        const samples = pickStyleSamples(out.comments, { max: 5 });
        const added = samples.length ? addStyleSamples(samples, { bvid: out.bvid, title: out.title }) : [];
        return text({
          ok: true, bvid: out.bvid, title: out.title, count: out.comments.length,
          styleSamples: samples,
          saved: added.map((x) => ({ id: x.id, text: x.text })),
          note: '这些只是别人的说话方式样本，不是事实来源；不要照抄，也不要引用其中的观点。已存入语料库，主人可查看和修改。'
        });
      }
      return text(out);
    } catch (e) { return fail('读评论失败：' + (e?.message ?? e)); }
  }
);

server.tool(
  'leisure_comment_history',
  '查看最近读过哪些视频的评论（bvid、标题、读了几条、热度最高的前三句摘要）。',
  { limit: z.number().int().min(1).max(20).optional() },
  async ({ limit }) => text({ ok: true, reads: recentCommentReads(limit ?? 5) })
);


server.tool(
  'leisure_style_library',
  '查看自己学到的说话方式语料库（主人也能在控制台看到并修改）。只返回短样本，不含评论原文。',
  { limit: z.number().int().min(1).max(50).optional() },
  async ({ limit }) => text({ ok: true, entries: listStyleEntries({ limit: limit ?? 20 }) })
);


server.tool(
  'leisure_learn_word',
  '学一个新用语（网梗/缩略语/口头禅）。必须同时给出"主人能看懂的解释"，解释不清就不许记。记下来以后聊天可以用来，但要在合适场合用。',
  {
    term: z.string().describe('用语本身，2~12 字，例如 绷不住了'),
    meaning: z.string().describe('一句人话解释它是什么意思、什么场合用，4~60 字'),
    example: z.string().optional().describe('可选：一个例句')
  },
  async ({ term, meaning, example }) => {
    try {
      const e = addGlossaryEntry({ term, meaning, example: example ?? '' });
      return text({ ok: true, entry: e, note: '已存进用语库，主人能在面板看到并修改' });
    } catch (err) { return fail('没记住：' + (err?.message ?? err)); }
  }
);

server.tool(
  'leisure_glossary',
  '查看自己学到的用语库（词 + 解释），主人也能在面板改。',
  { limit: z.number().int().min(1).max(50).optional() },
  async ({ limit }) => text({ ok: true, entries: listGlossary({ limit: limit ?? 20 }) })
);

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))await server.connect(new StdioServerTransport());

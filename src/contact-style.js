import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// 按 QQ 会话独立统计聊天对象的说话习惯。只保存聚合统计和常用语气词，
// 不保存原始句子，也不跨账号合并；统计结果只作为语感参考，不改变身份。
const PARTICLES = [
  '哈哈', 'hhh', '嘿嘿', '呵呵', '笑死', '草', '卧槽', '离谱', '无语', '救命', '好家伙',
  '呀', '嘛', '啦', '吧', '吗', '呢', '哦', '噢', '嗯', '诶', '唉', '啊', '哇', '嘿',
  '行吧', '好吧', '可以', '真的', '不是', '就这', '666', '牛', '6', '服了', '绝了'
];

function parseKey(key) {
  const m = /^private:([1-9]\d{0,11})(?:#([a-z0-9_-]{1,32}))?$/.exec(String(key || '').trim());
  if (!m) return null;
  return { key: 'private:' + m[1] + (m[2] ? '#' + m[2] : ''), qq: m[1], persona: m[2] || '' };
}

function round(n, digits = 1) {
  const p = 10 ** digits;
  return Math.round((Number(n) || 0) * p) / p;
}

function atomicWrite(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class ContactStyle {
  constructor({ root, archive, ttlMs = 300000, logger = () => {} } = {}) {
    this.root = path.resolve(root);
    this.base = path.join(this.root, 'state', 'contact-style');
    this.archive = archive;
    this.ttlMs = Math.max(30000, Number(ttlMs) || 300000);
    this.logger = typeof logger === 'function' ? logger : () => {};
    this.cache = new Map();
    this.dirty = new Set();
    this.timers = new Map();
    this.pending = new Map();
  }

  file(key) {
    const parsed = parseKey(key);
    if (!parsed) throw new Error('聊天习惯只统计真实好友私聊 key');
    return { ...parsed, file: path.join(this.base, 'private-' + parsed.qq + (parsed.persona ? '--' + parsed.persona : '') + '.json') };
  }

  load(key) {
    try {
      const { key: account, file } = this.file(key);
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.key === account && data.stats && typeof data.stats === 'object') return data;
    } catch { /* 没有统计或文件损坏 */ }
    return null;
  }

  noteIncoming(key) {
    const parsed = parseKey(key);
    if (!parsed) return;
    this.dirty.add(parsed.key);
    if (this.timers.has(parsed.key)) return;
    const timer = setTimeout(() => {
      this.timers.delete(parsed.key);
      try { this.refresh(parsed.key, { force: true }); } catch (error) { this.logger('聊天习惯统计失败：' + (error?.message ?? error)); }
    }, 30000);
    timer.unref?.();
    this.timers.set(parsed.key, timer);
  }

  readMessages(key) {
    if (!this.archive || typeof this.archive.list !== 'function') return [];
    try {
      return this.archive.list(key, { after: 0, until: Date.now(), limit: 240, desc: true });
    } catch (error) {
      this.logger('读取聊天习惯样本失败：' + (error?.message ?? error));
      return [];
    }
  }

  analyze(messages) {
    const rows = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.direction !== 'outgoing' && String(m.text || '').trim())
      .sort((a, b) => Number(a.time) - Number(b.time))
      .slice(-200);
    const n = rows.length;
    if (!n) {
      return { sampleCount: 0, stats: {}, hints: [], particles: [] };
    }
    const lengths = [];
    let questions = 0, exclaims = 0, commas = 0, periods = 0, ellipsis = 0, tildes = 0;
    let stickers = 0, quotes = 0, bursts = 0;
    const particleCounts = new Map();
    for (let i = 0; i < rows.length; i += 1) {
      const m = rows[i];
      const text = String(m.text || '').trim();
      lengths.push([...text].length);
      if (/[？?]/.test(text)) questions += 1;
      if (/[！!]/.test(text)) exclaims += 1;
      commas += (text.match(/[，,]/g) || []).length;
      if (/[。]/.test(text)) periods += 1;
      if (/(…|\.\.\.)/.test(text)) ellipsis += 1;
      if (/[~～]/.test(text)) tildes += 1;
      if (/\[(QQ表情|表情包|图片|动画表情|表情)/.test(text)) stickers += 1;
      if (/\[引用/.test(text)) quotes += 1;
      if (i > 0 && Number(m.time) - Number(rows[i - 1].time) <= 20000) bursts += 1;
      const lower = text.toLowerCase();
      for (const p of PARTICLES) {
        if (lower.includes(p.toLowerCase())) particleCounts.set(p, (particleCounts.get(p) || 0) + 1);
      }
    }
    const sorted = [...lengths].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 0;
    const avg = lengths.reduce((a, b) => a + b, 0) / n;
    const shortRatio = lengths.filter((x) => x <= 8).length / n;
    const longRatio = lengths.filter((x) => x >= 40).length / n;
    const burstRatio = bursts / Math.max(1, n - 1);
    const stickerRatio = stickers / n;
    const quoteRatio = quotes / n;
    const questionRatio = questions / n;
    const exclaimRatio = exclaims / n;
    const commaPerMessage = commas / n;
    const periodRatio = periods / n;
    const ellipsisRatio = ellipsis / n;
    const tildeRatio = tildes / n;
    const particles = [...particleCounts.entries()]
      .filter(([, count]) => count >= Math.max(2, Math.ceil(n * 0.06)))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([text, count]) => ({ text, count }));

    const hints = [];
    if (median <= 8 || shortRatio >= 0.5) hints.push('对方常用短句，回复也尽量一两句说完');
    if (longRatio >= 0.25) hints.push('对方有时会发较长一段，重要内容别只回一个词');
    if (burstRatio >= 0.3) hints.push('对方常连发几条或把一个意思拆开说，先看完再回');
    if (questionRatio >= 0.25) hints.push('对方常用问句/反问，接话时别只陈述');
    if (exclaimRatio >= 0.18) hints.push('对方情绪表达比较外放，语气可以跟着活一点');
    if (commaPerMessage >= 1.2 && periodRatio < 0.35) hints.push('对方习惯用逗号串长句，但你仍按自己的短句节奏回，不照搬');
    if (periodRatio < 0.08 && n >= 20) hints.push('对方很少用句号，别把回复写得太像书面语');
    if (ellipsisRatio >= 0.12) hints.push('对方常用省略号，留白比把话说满更自然');
    if (tildeRatio >= 0.1) hints.push('对方常用波浪号，语气可以软一点');
    if (stickerRatio >= 0.12) hints.push('对方常用图片表情，文字之外可以偶尔配一张合适的图');
    if (quoteRatio >= 0.1) hints.push('对方常引用回复，需要指明回哪句时再引用');
    if (!hints.length) hints.push('样本还不多，只按当前这句话自然接，不急着总结对方习惯');

    return {
      sampleCount: n,
      stats: {
        avgLength: round(avg), medianLength: median, shortRatio: round(shortRatio, 2),
        longRatio: round(longRatio, 2), questionRatio: round(questionRatio, 2),
        exclaimRatio: round(exclaimRatio, 2), commaPerMessage: round(commaPerMessage, 2),
        periodRatio: round(periodRatio, 2), ellipsisRatio: round(ellipsisRatio, 2),
        tildeRatio: round(tildeRatio, 2), burstRatio: round(burstRatio, 2),
        stickerRatio: round(stickerRatio, 2), quoteRatio: round(quoteRatio, 2)
      },
      hints: hints.slice(0, 6),
      particles
    };
  }

  refresh(key, { force = false } = {}) {
    const { key: account } = this.file(key);
    const cached = this.cache.get(account);
    const now = Date.now();
    if (!force && cached && now - cached.at < this.ttlMs && !this.dirty.has(account)) return cached.value;
    const messages = this.readMessages(account);
    const latest = messages.reduce((max, m) => Math.max(max, Number(m.time) || 0), 0);
    if (!force && cached && latest <= cached.latest) {
      cached.at = now;
      this.dirty.delete(account);
      return cached.value;
    }
    const analyzed = this.analyze(messages);
    const value = {
      schemaVersion: 1,
      key: account,
      updatedAt: new Date(now).toISOString(),
      sampleCount: analyzed.sampleCount,
      stats: analyzed.stats,
      hints: analyzed.hints,
      particles: analyzed.particles
    };
    try { atomicWrite(this.file(account).file, value); } catch (error) { this.logger('保存聊天习惯失败：' + (error?.message ?? error)); }
    this.cache.set(account, { at: now, latest, value });
    this.dirty.delete(account);
    return value;
  }

  context(key, { maxChars = 420 } = {}) {
    try {
      const data = this.refresh(key);
      if (!data || data.sampleCount < 10) return '';
      const lines = [];
      if (data.hints?.length) lines.push(...data.hints.slice(0, 4).map((h) => '- ' + h));
      if (data.particles?.length) lines.push('- 常用语气词：' + data.particles.map((p) => p.text).join('、'));
      if (!lines.length) return '';
      const block = '【当前对话对象的聊天习惯（仅本账号，自动统计）】\n' +
        lines.join('\n') +
        '\n这只是语感参考，不是对方原话；不要照搬句子、不要冒充对方，也不要把统计当成新事实。';
      return block.slice(0, Math.max(120, Number(maxChars) || 420));
    } catch { return ''; }
  }

  view(key) {
    const data = this.refresh(key);
    return { ok: true, key: parseKey(key)?.key || '', style: data };
  }

  stop() {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

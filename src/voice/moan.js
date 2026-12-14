// 呻吟/喘息标记 → 语音模型可消费的写法。
//
// 背景：BreezeBlue 目前只提供 breeze-tts-2 / breeze-tts-2-multilingual 两个模型，
// 二者都是朗读模型，不认 ElevenLabs v3 的音频标签。所以这里分两条路：
//   - 支持标签的模型（模型名带 v3）：中文标记翻译成 [moans] [breathing] 等标签；
//   - 不支持的模型：把标记翻译成可读的气口符号（省略号 + 短音节 + 标点停顿），
//     靠朗读模型自身的停顿和 ffmpeg 后处理做出喘息感。
//
// 标记写法（任选）：〔喘〕〔呻吟〕〔叹气〕〔抽气〕〔耳语〕〔笑〕，也接受 [] （） 【】。

const MARK = /[〔\[(（【]\s*(喘|呻吟|叹气|抽气|耳语|笑|吸气|颤)\s*[〕\])）】]/g;

// 模型方（大模型）常按 ElevenLabs 习惯吐英文标签。朗读模型会把 [moans] 念成单词，
// 所以先统一归一化成中文标记，再按模型能力翻译。
const EN_TAG = /\[\s*(moans?|breathings?|sighs?|gasps?|whispers?|laughs?|trembl\w*)\s*\]/gi;
const EN_MAP = {
  moan: '呻吟', moans: '呻吟', breathing: '喘', breathings: '喘',
  sigh: '叹气', sighs: '叹气', gasp: '抽气', gasps: '抽气',
  whisper: '耳语', whispers: '耳语', laugh: '笑', laughs: '笑'
};

function normalize(raw) {
  return String(raw || '').replace(EN_TAG, (_, k) => {
    const key = String(k).toLowerCase();
    const zh = EN_MAP[key] || (key.startsWith('trembl') ? '颤' : '喘');
    return '〔' + zh + '〕';
  });
}

// v3 标签路
const TAGS = {
  喘: '[breathing]',
  吸气: '[breathing]',
  呻吟: '[moans]',
  叹气: '[sighs]',
  抽气: '[gasps]',
  耳语: '[whispers]',
  笑: '[laughs softly]',
  颤: '[trembling]'
};

// 朗读模型路：标记换成气口，前后加停顿
const BREATHS = {
  喘: '……呼……',
  吸气: '……吸……',
  呻吟: '……嗯……',
  叹气: '……唉……',
  抽气: '……嘶……',
  耳语: '……',
  笑: '……呵……',
  颤: '……'
};

export const MOAN_MARK = MARK;

export function hasMoanMark(text) {
  MARK.lastIndex = 0;
  return MARK.test(normalize(text));
}

/** 模型是否支持 v3 音频标签。当前 BreezeBlue 的 breeze-tts-2 不支持。 */
export function supportsTags(model) {
  return /v3/i.test(String(model || ''));
}

/** v3 路：标记 → 音频标签 */
export function applyAudioTags(text) {
  return normalize(text).replace(MARK, (_, k) => (TAGS[k] || '') + ' ');
}

/** 朗读模型路：标记 → 气口短音节 */
export function applyBreathMarks(text) {
  return normalize(text).replace(MARK, (_, k) => BREATHS[k] || '……');
}

/**
 * 统一入口：按模型能力把文本变成最终要送给 TTS 的字符串。
 * 纯文本（无标记）原样返回，保证普通语音完全不受影响。
 */
export function shapeForTts(text, model) {
  const raw = String(text || '');
  if (!hasMoanMark(raw)) return raw;
  const out = supportsTags(model) ? applyAudioTags(raw) : applyBreathMarks(raw);
  // 连续标点会拖慢朗读节奏，压一下
  return out.replace(/[…]{3,}/g, '……').replace(/\s{2,}/g, ' ').trim();
}

/** 判断这段文本是不是"亲昵/呻吟"场景，供上层决定用哪套 instructions 与语速。 */
export function isIntimate(text) {
  const raw = String(text || '');
  return /^[〔【\[(（]\s*亲昵\s*[〕】\])）]/.test(raw) || hasMoanMark(raw);
}

// A tool flag alone cannot claim a fresh human voice request.
// 规则：必须能在当前会话的入站消息里找到一条 10 分钟内的「语音请求」。
// 优先用 sourceMessageId 精确定位；找不到时退回最近一条入站消息。
// 旧实现只认「最近一条入站且 messageId 完全相等」，模型一旦传了稍旧的
// sourceMessageId，explicit 就被降级成概率判定，语音被误拒（2026-10-31 零星语音故障即此原因）。
export function requestedVoice(messages, key, sourceMessageId, now = Date.now()) {
  const inbound = [...(messages || [])].filter((m) => !m.isSelf && String(m.userId) === key.split(':')[1]);
  if (!inbound.length) return false;
  const target = (sourceMessageId && inbound.find((m) => String(m.messageId) === String(sourceMessageId))) || inbound[inbound.length - 1];
  const at = Number(target.time);
  if (!Number.isFinite(at) || now - at < 0 || now - at > 600000) return false;
  const text = String(target.text || target.plain || '');
  if (/不要.*语音|别.*语音|不想.*听|只.*文字/.test(text)) return false;
  return /语音|想听|还要听|继续.*(说|听)|再.*(听|说).*一句|用声音/.test(text);
}

/** 只用于诊断：说明 explicit 为什么没成立，不参与放行判断。 */
export function explainVoiceRequest(messages, key, sourceMessageId, now = Date.now()) {
  const inbound = [...(messages || [])].filter((m) => !m.isSelf && String(m.userId) === key.split(':')[1]);
  if (!inbound.length) return '当前会话没有入站消息';
  const target = (sourceMessageId && inbound.find((m) => String(m.messageId) === String(sourceMessageId))) || inbound[inbound.length - 1];
  const at = Number(target.time);
  if (!Number.isFinite(at)) return '入站消息缺少时间';
  const age = now - at;
  if (age > 600000) return `最近的入站消息已过期（${Math.round(age / 1000)} 秒前，上限 600 秒）`;
  const text = String(target.text || target.plain || '');
  if (/不要.*语音|别.*语音|不想.*听|只.*文字/.test(text)) return '最近消息明确表示不要语音';
  if (!/语音|想听|还要听|继续.*(说|听)|再.*(听|说).*一句|用声音/.test(text)) return '最近消息里没有语音请求';
  return '已确认语音请求';
}

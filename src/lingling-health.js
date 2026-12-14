import {needsReplyResume} from './conversation-safety.js';

// A collector is a buffer, not proof that a turn is active. Late session
// metadata can arrive after turn/end; only turn/start opens another buffer.
export function collectTurn(buffers, sid, event, create) {
  if (event.type === 'turn/start' && !buffers.has(sid)) buffers.set(sid,create());
  return buffers.get(sid)?.push(event);
}

export function pendingOwner(st,seq,now=Date.now()) {
  return Number.isSafeInteger(seq) && seq>0 && st?.lastUnreadSeq===seq &&
    needsReplyResume(st,now) && st.unread.some(m=>m.seq===seq && m.isOwner && !m.isSelf && m.kind!=='poke');
}

export function deliveryIssue(st,seq,error,rejected=false,now=Date.now()) {
  if(!pendingOwner(st,seq,now))return null;
  const msg=String(error?.message ?? error);
  const conflict=/already registered|agent-preset\/invalid|preset.*冲突/i.test(msg);
  // A timeout after submitting a prompt could mean it actually ran. Never
  // resend such a prompt or repeat a potentially side-effecting tool.
  const retryable=rejected || conflict || /session\.create failed|无法为 .* 创建 DSH 会话|preset .*不可用/.test(msg);
  const previous=st.deliveryIssue;
  const failures=previous?.seq===seq ? previous.failures+1 : 1;
  const delay=[15000,60000,180000][failures-1];
  const nextAt=retryable && delay ? now+delay : 0;
  const category=conflict?'preset':retryable?'rejected':'unknown';
  st.deliveryIssue={seq,category,failures,at:now,nextAt};
  return {notice:conflict?'陪伴模式的插件配置有冲突，刚才的消息没能处理。已保留未读，会自动重试。':
    !retryable?'刚才的消息没能确认是否处理成功，我先不重复执行。':
    failures===2?'陪伴模式暂时没接上，消息还在，会再试一次。':'',category};
}

export function retryDue(st,now=Date.now()) {
  const item=st?.deliveryIssue;
  return !!item?.nextAt && now>=item.nextAt && pendingOwner(st,item.seq,now);
}

export function healthSummary(st,ready,paused,now=Date.now()) {
  if(paused)return '已暂停';
  if(!ready)return '等待连接';
  const issue=st?.deliveryIssue;
  if(!issue || !pendingOwner(st,issue.seq,now))return '已连接';
  const label={preset:'陪伴插件配置异常',rejected:'会话投递失败',unknown:'投递结果待确认'}[issue.category];
  return label+(issue.nextAt?'，等待重试':'');
}

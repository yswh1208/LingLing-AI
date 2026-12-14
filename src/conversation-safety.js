export function isStalledTurn({now=Date.now(),lastProgress=0,startedAt=0,activeWait=false,maxWaitMs=600000,quietMs=120000,stallMs=240000}={}){
 const last=Math.max(Number(lastProgress)||0,Number(startedAt)||0);if(!last)return false;
 const grace=activeWait?Math.max(stallMs,Number(maxWaitMs)+Number(quietMs)+30000):stallMs;
 return now-last>=grace;
}
export function createRetryBudget(limit=1){const counts=new Map();return {claim(key,seq){const id=key+':'+seq,n=counts.get(id)||0;if(n>=limit)return false;counts.set(id,n+1);while(counts.size>512)counts.delete(counts.keys().next().value);return true;}};}

export function hasPendingErrorReply(st,now=Date.now()){
 const incoming=Number(st?.lastIncomingAt)||0,reply=Number(st?.lastAiReplyAt)||0;
 return incoming>0&&incoming<=now&&now-incoming<1800000&&incoming>reply;
}
export function claimErrorNotice(st,now=Date.now()){
 const seq=Number(st?.lastUnreadSeq)||0;
 if(!Number.isSafeInteger(seq)||seq<=0||Number(st.lastErrorNoticeSeq)===seq||now-(Number(st.lastErrorNoticeAt)||0)<=120000)return false;
 st.lastErrorNoticeAt=now;st.lastErrorNoticeSeq=seq;return true;
}

// A message arriving between the last send and wait() must not become its own baseline.
export function unansweredMessages(st,now=Date.now()) {
 return (st?.unread||[]).filter(m=>m&&!m.isSelf && Number(m.time)>Number(st.lastAiReplyAt||0) && Number(m.time)<=now && now-Number(m.time)<1800000);
}
export function waitBaseline(st,now=Date.now()) {
 const seqs=unansweredMessages(st,now).map(m=>Number(m.seq)).filter(n=>Number.isSafeInteger(n)&&n>0);
 return seqs.length ? Math.min(Number(st.lastUnreadSeq)||0,Math.min(...seqs)-1) : Number(st.lastUnreadSeq)||0;
}
export function needsReplyResume(st,now=Date.now()) {return unansweredMessages(st,now).length>0 && Number(st.lastIncomingAt)>Number(st.lastAiReplyAt||0);}

// Per-contact proactive policy. Pending rounds are transient; counters persist.
export function localHour(settings={},now=Date.now()) {
 return Number(new Intl.DateTimeFormat('en-GB',{timeZone:settings.timezone||'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(new Date(now)));
}
export function proactiveEligible(st,p={},now=Date.now()) {
 const day=new Date(now).toLocaleDateString('sv-SE',{timeZone:p.timezone||'Asia/Shanghai'});
 if(p.maxDaily && st.proactiveState?.day===day && Number(st.proactiveState?.dailyCount||0)>=p.maxDaily)return false;
 if(p.enabled===false||!st.lastIncomingAt||st.proactiveState?.muted)return false;
 if(Number(st.proactiveState?.pauseUntil||0)>now)return false;
 if(Number(st.proactiveState?.unanswered||0)>=Number(p.maxConsecutiveRounds??2))return false;
 const h=localHour(p,now), start=Number(p.activeStartHour??0),end=Number(p.activeEndHour??24);
 if(!(start===end||(start<end?h>=start&&h<end:h>=start||h<end)))return false;
 const last=Math.max(Number(st.lastIncomingAt)||0,Number(st.lastAiReplyAt)||0,Number(st.proactiveState?.lastSentAt)||0);
 return now-last>=Number(p.idleThresholdMs??600000);
}
export function proactiveProbability(p={},now=Date.now()) {
 const h=localHour(p,now);return Math.max(0,Math.min(1,Number(h>=23||h<9?p.nightProbability??0.08:p.probability??1)));
}
export function noteHuman(st,text='',now=Date.now()) {
 st.proactiveState={...st.proactiveState,unanswered:0,pauseUntil:0};st.proactivePending=null;st.lastIncomingAt=now;
 const s=String(text).trim().replace(/[。！!～~]+$/g,'');
 if(['先别主动找我','暂停主动聊天','关闭主动聊天','别主动找我'].includes(s))st.proactiveState.muted=true;
 if(['恢复主动聊天','可以主动找我了','开启主动聊天'].includes(s))st.proactiveState.muted=false;
 if(['我去忙了','上课了','开会了','晚安','先不聊了','我睡了'].includes(s))st.proactiveState.pauseUntil=now+3600000;
}
export function beginProactive(st,now=Date.now()) {st.proactivePending={incomingAt:st.lastIncomingAt,startedAt:now,sent:false};}
export function noteProactiveSend(st,now=Date.now()) {
 const pending=st?.proactivePending;
 if(!pending||pending.sent||pending.incomingAt!==st.lastIncomingAt||now-pending.startedAt>1800000)return false;
 const day=new Date(now).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),dailyCount=st.proactiveState?.day===day?Number(st.proactiveState?.dailyCount||0)+1:1;
 pending.sent=true;st.proactiveState={...st.proactiveState,day,dailyCount,unanswered:Number(st.proactiveState?.unanswered||0)+1,lastSentAt:now};return true;
}

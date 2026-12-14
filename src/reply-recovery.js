// Small recovery guards: never forward model text, and never generate repeated nudges.
export function createReplyRecovery({setTimer=setTimeout,clearTimer=clearTimeout,workDelayMs=60000}={}) {
  const work=new Map();
  const repaired=new Map();
  const finishWork=id=>{const item=work.get(id);if(item){clearTimer(item.timer);work.delete(id);}};
  return {
    finishWork,
    startWork(id,isCurrent,onSlow){
      finishWork(id);
      const item={timer:null};
      item.timer=setTimer(()=>{
        if(work.get(id)!==item)return;
        work.delete(id);
        if(isCurrent())Promise.resolve().then(()=>{if(isCurrent())return onSlow();}).catch(()=>{});
      },workDelayMs);
      item.timer?.unref?.();
      work.set(id,item);
    },
    claimDeliveryRepair({key,sessionId,lastIncomingAt,lastAiReplyAt,lastUnreadSeq,now=Date.now()}){
      // 补救只作用于私聊：群聊里“没有说话”经常就是正常潜水，硬补会变成刷屏。
      // 以前这里只允许管理员私聊，导致其他人（如联系人甲）在大肥鱼/夏以昼没调用发送工具时
      // 既拿不到补救、又依赖那条会泄露内部文本的“文本兜底”。现在补救对所有私聊开放，
      // 仍然保证“同一未读消息最多补救一次”，且补救只提示模型，不转发任何回合文本。
      if(!/^private:[1-9]\d*$/.test(String(key??''))||!sessionId)return false;
      if(!Number.isSafeInteger(lastUnreadSeq)||lastUnreadSeq<=0)return false;
      if(!Number.isFinite(lastIncomingAt)||lastIncomingAt<=0||lastIncomingAt>now||now-lastIncomingAt>600000)return false;
      if(lastIncomingAt<=(Number(lastAiReplyAt)||0))return false;
      const id=sessionId+':'+key;
      if((repaired.get(id)||0)>=lastUnreadSeq)return false;
      repaired.set(id,lastUnreadSeq);
      if(repaired.size>128)repaired.delete(repaired.keys().next().value);
      return true;
    }
  };
}

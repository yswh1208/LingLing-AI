const clean=s=>String(s||'').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
const grams=s=>new Set([...s].slice(0,-1).map((_,i)=>s.slice(i,i+2)));
function sharedRun(a,b){
  let previous=Array(b.length+1).fill(0),best=0;
  for(let i=0;i<a.length;i++){
    const row=Array(b.length+1).fill(0);
    for(let j=0;j<b.length;j++)if(a[i]===b[j]){row[j+1]=previous[j]+1;best=Math.max(best,row[j+1]);}
    previous=row;
  }
  return best;
}
export function lifeNovelty(candidate,recent=[]){
  if(candidate?.hasNewEvent===false||candidate?.skip===true)return {accept:false,reason:'本次没有新的生活进展'};
  const current=clean(candidate.summaryPublic);if(!current)return {accept:false,reason:'没有具体事件'};
  const a=grams(current);
  for(const e of recent.filter(e=>e.sourceKind!=='tool_activity').slice(0,10)){
    const old=clean(e.summaryPublic||e.summary);if(!old)continue;
    const b=grams(old);const common=[...a].filter(x=>b.has(x)).length;
    const overlap=common/Math.max(1,Math.min(a.size,b.size));
    const run=sharedRun(current,old);
    if((Math.min(current.length,old.length)>=12&&(current.includes(old)||old.includes(current)))||overlap>=.65||(run>=14&&run/Math.min(current.length,old.length)>=.28))
      return {accept:false,reason:'与近期生活内容高度重复',matchedTitle:e.title||'',overlap};
  }
  return {accept:true};
}

export function recurringLifeDetails(recent=[]){
  const counts=new Map();
  for(const e of recent.filter(e=>e.sourceKind!=='tool_activity').slice(0,8)){
    for(const g of grams(clean(e.summaryPublic||e.summary)))counts.set(g,(counts.get(g)||0)+1);
  }
  return [...counts].filter(([g,n])=>n>=3&&!/^(刚刚|刚把|一点|一下|有点|已经|还是|自己|然后|今天|昨天|了的|上的)$/.test(g)).sort((a,b)=>b[1]-a[1]).slice(0,16).map(([g])=>g);
}

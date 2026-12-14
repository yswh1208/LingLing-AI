// Learn only from completed media, never from private chats, failed searches or titles alone.
export function recentInterests(cards,now=Date.now()){
  const stats=new Map(), seen=new Set();
  for(const row of cards){
    const age=(now-Date.parse(row.at))/86400000;
    const keyword=String(row.keyword||'').trim();
    if(!(age>=0 && age<=28)||!row.bvid||seen.has(row.bvid)||row.status!=='saved'||
       row.evidence?.content?.complete!==true||!row.card||!/^[\p{Script=Han}a-zA-Z0-9]{2,12}$/u.test(keyword))continue;
    seen.add(row.bvid);
    const stat=stats.get(keyword) || {total:0,useful:0,days:new Set()};
    const weight=2**(-age/10);
    stat.total+=weight;
    if(row.card.adopt===true && !row.card.repetitive){
      stat.days.add(new Date(Date.parse(row.at)+28800000).toISOString().slice(0,10));
      stat.useful+=weight;
    }
    stats.set(keyword,stat);
  }
  return [...stats].filter(([,s])=>s.days.size>=2 && s.useful>=1 && s.useful/s.total>=0.5)
    .map(([keyword,s])=>({keyword,score:(s.useful+1)/(s.total+3)*Math.min(s.days.size/3,1)}))
    .sort((a,b)=>b.score-a.score).slice(0,5).map(x=>x.keyword);
}

export function pickInterest(pool,interests,random=Math.random){
  const matching=pool.filter(keyword=>interests.includes(keyword));
  const choices=matching.length && random()<0.3 ? matching : pool;
  return choices[Math.floor(random()*choices.length)];
}

// Fiction progresses separately from reading notes, even after many days of reading.
export function storyHistory(events,now=Date.now()){
  const done=events.filter(e=>e.status==='done' && Date.parse(e.at)<=now)
    .sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
  const stories=done.filter(e=>e.sourceKind==='roleplay_fiction').slice(0,6);
  const books=done.filter(e=>e.sourceKind==='tool_activity'&&e.reading).slice(0,2);
  return [...stories,...books].sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
}

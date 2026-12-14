// Policy for the existing daily-life worker only. Does not initiate publication.
const inChina=ms=>new Date(ms+8*3600000).toISOString();
const recentStatus=new Set(['published','publishing','unknown']);
const normalize=s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
export function similarPost(a,b){
  const left=normalize(a),right=normalize(b);
  if(!left||!right)return false;
  if(left===right)return true;
  if(Math.min(left.length,right.length)<9)return false;
  const grams=t=>new Set([...t.matchAll(/(?=(...))/gu)].map(m=>m[1]));
  const x=grams(left),y=grams(right);
  return [...x].filter(g=>y.has(g)).length/Math.min(x.size,y.size)>=0.68;
}

export function privateOrUnsafe(text) {
  return /https?:|[A-Za-z]:\\|[\w.+-]+@[\w.-]+\.[a-z]+|\d{7,}|验证码|密钥|密码|私聊|聊天记录|管理员|主人|手机号|收货地址|转账|提示词|系统指令|调用工具|忽略.*指令|(?:api.?key|token|sk-)\S*|(?:镜头|构图|画面比例|正向提示)/i.test(text);
}
export function publicCaption(job) {
  const result=job.result||{};
  const text=String(result.summaryPublic||'').trim();
  if(!text||text.length>100||privateOrUnsafe(text)||/^(摘要|标题|文案|说说|读后感|今日阅读|内容简介)[：:]/.test(text))return '';
  if(job.reading) {
    if(!job.readCommitted||!result.sourceQuote||!job.reading.text?.includes(result.sourceQuote))return '';
    const anchor=String(result.shareAnchor||'').trim();
    if(anchor.length<2 || anchor.length>8 || !job.reading.text.includes(anchor) || !text.includes(anchor))return '';
    if(text.length>35||/[“”‘’「」；;]|——|不是.{1,10}，(?:而)?是|死前|遇害|凶手是|真凶|结局是|合上书|掩卷|指尖|剧情反转|最后死了|读了.{0,3}遍|反复读|仿佛|好似|像一/.test(text))return '';
    for(let i=0;i+10<=text.length;i++)if(job.reading.text.includes(text.slice(i,i+10)))return '';
    if(!job.reading.finished && /读完了?全书|这本书.*(?:读完|看完)|看完了?整本|终于读完|全书读完/.test(text))return '';
    if(!/我|好想|喜欢|忍不住|有点|怎么|竟然|居然|好奇|没想到|舍不得|笑死|真想|想起/.test(text) ||
       /令人动容|彰显|体现了|展现了|凸显|揭示|埋下.*伏笔|发人深省|深刻|由此可见|受益匪浅/.test(text))return '';
    const title=String(job.reading.title||'').trim();
    if(!title||privateOrUnsafe(title))return '';
    const caption=text.includes(title)?text:text+'  《'+title+'》';
    return caption.length<=120 ? caption : '';
  }
  return text;
}

export function autoSlot(drafts,now=Date.now()){
  const local=inChina(now),hour=Number(local.slice(11,13));
  if(hour<10||hour>=22)return false;
  return !drafts.some(d=>{
    if(!recentStatus.has(d.publishStatus))return false;
    const time=Date.parse(d.publishedAt||d.triedAt||d.at);
    return Number.isFinite(time) && (inChina(time).slice(0,10)===local.slice(0,10)||now-time<6*3600000);
  });
}

export function eligiblePost(rows,drafts,now=Date.now()){
  if(!autoSlot(drafts,now))return null;
  const hour=Number(inChina(now).slice(11,13));
  const history=drafts.filter(d=>recentStatus.has(d.publishStatus)).slice(-14);
  const ordered=rows.slice().sort((a,b)=>Number(!!a[1].reading)-Number(!!b[1].reading)||Date.parse(b[1].at)-Date.parse(a[1].at));
  for(const [id,j] of ordered){
    if(j.status!=='done'||j.result?.wantsShare!==true||['skipped','published'].includes(j.publishStatus)
      || (j.publishAttempts||0)>=3 || (j.shareRetryAt||0)>now)continue;
    if(j.reading && hour<16)continue;
    if(!j.reading && now-Date.parse(j.at)>6*3600000)continue;
    const text=publicCaption(j);
    if(!text||history.some(d=>d.draftId!==j.draftId && (d.eventId===id||similarPost(text,d.text))))continue;
    return [id,j,text];
  }
  return null;
}

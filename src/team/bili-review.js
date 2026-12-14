import {SENSITIVE_RE} from '../sensitive.js';
const safe=(value,max)=>{const s=String(value||'').replace(/[\r\n]/g,' ').trim();return SENSITIVE_RE.test(s)?'（略去内部信息）':s.slice(0,max);};
export function buildBiliReview({date,cards=[]}){
  const byVideo=new Map();
  for(const c of cards){
    if(c.date!==date||!/^BV[0-9A-Za-z]{10}$/.test(c.bvid)||c.status!=='saved'||c.evidence?.content?.complete!==true||c.evidence.content.version!==2||!(c.evidence.content.chars>0)||!['read_content','read_comments','understand','saved'].every(k=>c.steps?.[k]==='done')||!c.card)continue;
    if(!byVideo.has(c.bvid))byVideo.set(c.bvid,c);
  }
  const rows=[...byVideo.values()],lines=['【零零 · B站学习成果】'];
  if(!rows.length)return {count:0,bvids:[],text:lines[0]+'\n今天还没有完成“内容＋评论＋理解”的新学习记录，不把只读标题或失败任务算成果。'};
  lines.push('今天完成 '+rows.length+' 个视频的内容与评论学习，选出以下记录复盘：');
  for(const c of rows.slice(0,3)){const d=c.card;lines.push('\n《'+safe(c.title,45)+'》', '学到：'+safe(d.technique||d.pattern||d.reason,100),'适用：'+safe(d.fits,80),'留意：'+safe(d.avoid,70),'采用情况：'+(d.adopt===true?'作为表达参考':'暂不采用，保留分析记录'),'https://www.bilibili.com/video/'+c.bvid);}
  if(rows.length>3)lines.push('\n其余 '+(rows.length-3)+' 条留在本地学习记录里。');
  return {count:rows.length,bvids:rows.slice(0,3).map(c=>c.bvid),text:lines.join('\n')};
}

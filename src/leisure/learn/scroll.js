import fs from 'node:fs';
import path from 'node:path';
import {LEISURE_DIR,writeJsonAtomic} from '../paths.js';
import {beijingDate,listCards} from './store.js';

const dir=path.join(LEISURE_DIR,'learn');
export const policy={target:60,browse:150,visual:12,limit:1000000};
const file=date=>path.join(dir,'scroll-'+date+'.json');
export function cost(u){
 if(!Number.isInteger(u?.prompt_tokens)||!Number.isInteger(u?.completion_tokens)||u.prompt_tokens<1||u.completion_tokens<0)return null;
 return Math.ceil((u.prompt_tokens+10*u.completion_tokens)*(u.prompt_tokens<=32000?1:u.prompt_tokens<=128000?1.5:3));
}
export function ledger(date=beijingDate()){
 if(fs.existsSync(file(date))){
  const d=JSON.parse(fs.readFileSync(file(date),'utf8'));
  if(!Number.isSafeInteger(d.spent)||!Number.isSafeInteger(d.held)||d.spent<0||d.held<0)throw Error('视频预算账本异常');
  return d;
 }
 const prior=listCards({date,limit:200}).filter(c=>c.status==='saved');
 const spent=prior.reduce((n,c)=>n+(cost(c.card?.tokenUsage)??42000),0);
 // Earlier failed attempts have no usage record. Keep a safety allowance on migration day.
 return {date,spent,held:prior.length?150000:0,calls:prior.length,browse:[],visual:prior.filter(c=>c.evidence?.frames?.length).length,watched:prior.map(c=>c.bvid),favorites:[]};
}
export function rankVideos(items,history){
 const favorites=new Set(history.slice(0,120).filter(c=>c.author&&c.card?.adopt&&c.card?.videoNote).map(c=>c.author));
 const score=v=>(v.author&&favorites.has(v.author)?3:0)+Math.min(2,Math.log10(1+(Number(v.review)||0)))+
  (String(v.description||'').length>25?0.5:0);
 return [...items].sort((a,b)=>score(b)-score(a));
}
export function recordBrowse(items,keyword){
 const d=ledger(),seen=new Set(d.browse.map(v=>v.id));
 for(const v of items){
  if(seen.size>=policy.browse)break;
  if(!/^BV[\da-zA-Z]{10}$/.test(v?.bvid)||seen.has(v.bvid)||!v.title)continue;
  seen.add(v.bvid);
  d.browse.push({id:v.bvid,title:String(v.title).slice(0,100),author:String(v.author||"").slice(0,50),keyword});
 }
 writeJsonAtomic(file(d.date),d);
}
export function recordSaved(card){
 const d=ledger();
 if(d.watched.includes(card.bvid))return;
 d.watched.push(card.bvid);
 if(card.evidence.frames?.length)d.visual++;
 if(card.card?.adopt&&card.card.videoNote?.reaction&&d.favorites.length<5&&
    (card.card.visualNote||card.card.threadUsed||card.card.advances))
   d.favorites.push({id:card.bvid,title:card.title,topic:card.keyword,summary:card.card.videoNote.summary});
 writeJsonAtomic(file(d.date),d);
}
export function reserve(d,payload){
 if(payload.model!=='qwen3-vl-plus'||payload.max_tokens!==900)throw Error('视频模型费率未配置');
 const bytes=Buffer.byteLength(JSON.stringify(payload,(k,v)=>k==='image_url'?null:v));
 const content=payload.messages[1].content;
 const bound=bytes+1024+(Array.isArray(content)?content.filter(v=>v.type==='image_url').length*1500:0);
 if(bound>96000)throw Error('视频输入超过单条费用限额，跳过');
 const hold=Math.ceil((bound+9000)*(bound>32000?1.5:1));
 if(d.spent+d.held+hold>policy.limit){
   const err=Error('今日视频模型预算不足');
   err.code='BILI_BUDGET';err.retryAt=Date.parse(d.date+'T00:00:00+08:00')+86400000;
   throw err;
 }
 d.held+=hold;d.calls++;
 return hold;
}
// The pipeline holds process.lock across each call. Missing usage stays reserved.
export async function paidFetch(url,options,payload){
 if(!url.startsWith('https://dashscope.aliyuncs.com/'))throw Error('视频接口费率未配置');
 const d=ledger(),hold=reserve(d,payload);
 writeJsonAtomic(file(d.date),d);
 const response=await fetch(url,options);
 const body=await response.json().catch(()=>({}));
 const billed=cost(body.usage);
 if(billed!==null){
   const current=ledger(d.date);
   current.held-=hold;current.spent+=billed;
   writeJsonAtomic(file(d.date),current);
 }
 return {response,body};
}

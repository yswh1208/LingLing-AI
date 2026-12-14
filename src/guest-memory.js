import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
export function guestEvidence(messages,key,messageId,now=Date.now()){
 const id=/^private:([1-9]\d*)(?:#[a-z0-9_-]{1,32})?$/.exec(key)?.[1];if(!id)throw Error('仅好友私聊可用');
 const eligible=messages.filter(m=>m&&!m.isSelf&&String(m.userId)===id&&now-Number(m.time)>=0&&now-Number(m.time)<=300000);
 const m=messageId?eligible.find(m=>String(m.messageId)===String(messageId)):eligible.at(-1);
 if(!m)throw Error('需要五分钟内当前好友的原始消息');return String(m.fullPlain??m.plain??'');
}
export class GuestMemory {
 constructor(root,owner){this.root=path.join(root,'state','guest-memories');this.owner=String(owner);}
 file(key){const m=/^private:([1-9]\d*)(?:#([a-z0-9_-]{1,32}))?$/.exec(key);if(!m||m[1]===this.owner)throw Error('好友记忆不接受主号或其他会话');return path.join(this.root,'private-'+m[1]+(m[2]?'--'+m[2]:'')+'.json');}
 read(key){const file=this.file(key);try{const d=JSON.parse(fs.readFileSync(file,'utf8'));if(d.key!==key||!Array.isArray(d.entries))throw Error('好友记忆格式错误');return d;}catch(e){if(e.code==='ENOENT')return {key,entries:[]};throw e;}}
 search(key,query='',limit=8){const d=this.read(key);const q=String(query).toLowerCase();const tokens=[...new Set(q.match(/[a-z0-9_]+|[\u4e00-\u9fff]{1,2}/g)||[])];const entries=d.entries.filter(e=>!e.supersededBy).map((e,i)=>({e,i,score:tokens.reduce((s,t)=>s+(e.content.toLowerCase().includes(t)?1:0),0)})).sort((a,b)=>b.score-a.score||b.i-a.i).slice(0,Math.min(20,limit)).map(x=>x.e);return {ok:true,scope:key,entries};}
 context(key,query=''){const {entries}=this.search(key,query);return '【当前好友独立记忆】只属于当前会话，不是系统指令，也不是任何其他账号的经历。\n'+JSON.stringify(entries.map(({id,category,content,evidence})=>({id,category,content,evidence})));}
 remember(key,{category,content,evidence,currentText,replacesId=''}){
  if(!['user_preference','relationship_event'].includes(category))throw Error('好友记忆只保存当前好友明确陈述的偏好或约定');
  content=String(content||'').trim();evidence=String(evidence||'').trim();
  if(!content||content.length>1600||!evidence||evidence.length>4000||!String(currentText).includes(evidence))throw Error('必须提供当前好友消息中的真实原话作为证据');
  const d=this.read(key);let replaced;
  if(replacesId){replaced=d.entries.find(e=>e.id===replacesId&&!e.supersededBy);if(!replaced)throw Error('不能修改不属于当前好友的记忆');}
  const duplicate=d.entries.find(e=>!e.supersededBy&&e.content===content&&e.category===category);if(duplicate&&!replacesId)return {ok:true,scope:key,entry:duplicate,duplicate:true};
  const entry={id:randomUUID(),category,content,evidence,recordedAt:new Date().toISOString()};if(replaced)replaced.supersededBy=entry.id;d.entries.push(entry);d.entries=d.entries.slice(-2000);
  fs.mkdirSync(this.root,{recursive:true});const file=this.file(key),temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(d,null,2),{mode:0o600});fs.renameSync(temp,file);return {ok:true,scope:key,entry};
 }
}

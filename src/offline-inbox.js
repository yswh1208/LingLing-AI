import fs from 'node:fs';
import path from 'node:path';
export const messageId = e => String(e?.message_id ?? e?.msg_id ?? '');
export const messageTime = e => Number(e?.time)*1000;
export function recoveryPlan(messages,peer,self,seen,now=Date.now(),settings={}) {
 const valid=messages.filter(e=>messageId(e)&&Number.isFinite(messageTime(e))&&messageTime(e)<=now+5000).sort((a,b)=>messageTime(a)-messageTime(b));
 const lastOutgoing=Math.max(0,...valid.filter(e=>String(e.user_id??e.sender?.user_id)===String(self)).map(messageTime));
 return valid.filter(e=>String(e.user_id??e.sender?.user_id)===String(peer)&&!seen(messageId(e))&&now-messageTime(e)<=Number(settings.lookbackMs??86400000)).map(e=>{
  const text=(Array.isArray(e.message)?e.message:[]).filter(s=>s.type==='text').map(s=>s.data?.text||'').join('').trim();
  const command=/^\//.test(text)||['工作模式','陪伴模式','停止任务','停止','停','别做了','不用继续'].includes(text);
  return {event:e,reply:!command&&messageTime(e)>lastOutgoing&&now-messageTime(e)<=Number(settings.replyMaxAgeMs??1800000)};
 });
}
export class OfflineInbox {
 constructor(file){this.file=file;this.inflight=new Set();this.data={contacts:{}};if(fs.existsSync(file)){const raw=JSON.parse(fs.readFileSync(file,'utf8'));if(raw?.contacts&&typeof raw.contacts==='object')this.data=raw;}}
 ids(key){if(!/^private:[1-9]\d*(?:#[a-z0-9_-]{1,32})?$/.test(key))throw Error('invalid inbox key');return this.data.contacts[key]??=[];}
 has(key,id){return this.inflight.has(key+':'+id)||this.ids(key).includes(String(id));}
 seed(key,recent=[]){for(const m of recent){if(!m.isSelf&&m.messageId&&!this.ids(key).includes(String(m.messageId)))this.ids(key).push(String(m.messageId));}this.data.contacts[key]=this.ids(key).slice(-2000);}
 claim(key,id){id=String(id);if(!id||this.has(key,id))return false;this.inflight.add(key+':'+id);return true;}
 commit(key,id){id=String(id);if(!this.ids(key).includes(id))this.ids(key).push(id);this.data.contacts[key]=this.ids(key).slice(-2000);this.save();this.release(key,id);}
 release(key,id){this.inflight.delete(key+':'+id);}
 save(){fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(this.data));fs.renameSync(tmp,this.file);}
}

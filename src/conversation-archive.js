import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {looksLikeImageBuffer} from './safe-fetch.js';
export function archiveTerms(text){const s=String(text||'').toLowerCase();const out=new Set(s.match(/[a-z0-9_]+/g)||[]);for(const run of s.match(/[\u4e00-\u9fff]+/g)||[]){for(let i=0;i<run.length;i++){out.add(run[i]);if(i+1<run.length)out.add(run.slice(i,i+2));}}return [...out].slice(0,8192);}
function imageMime(b){if(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return ['image/png','png'];if(b[0]===255&&b[1]===216)return ['image/jpeg','jpg'];if(b.subarray(0,3).toString()==='GIF')return ['image/gif','gif'];return ['image/webp','webp'];}
export class ConversationArchive {
 constructor(root,options={}){this.root=path.join(root,'state','conversation-archive');this.enabled=options.enabled!==false;this.maxMediaBytes=Math.min(8*1024*1024,Number(options.maxMediaBytes)||4*1024*1024);this.maxAccountBytes=Number(options.maxAccountBytes)||512*1024*1024;this.maxTotalBytes=Number(options.maxTotalBytes)||2*1024*1024*1024;this.queue=[];this.active=0;this.waiters=[];this.usage=new Map();this.totalBytes=0;this.onError=options.onError||(()=>{});if(this.enabled&&fs.existsSync(this.root)){for(const dir of fs.readdirSync(this.root,{withFileTypes:true})){const dm=/^private-([1-9]\d*)(?:--([a-z0-9_-]{1,32}))?$/.exec(dir.name);if(!dir.isDirectory()||!dm)continue;const key='private:'+dm[1]+(dm[2]?'#'+dm[2]:'');const media=path.join(this.root,dir.name,'media');let size=0;try{for(const e of fs.readdirSync(media,{withFileTypes:true})){if(e.isFile())size+=fs.statSync(path.join(media,e.name)).size;}}catch(e){if(e.code!=='ENOENT')throw e;}this.usage.set(key,size);this.totalBytes+=size;if(fs.existsSync(path.join(this.folder(key),'archive.sqlite3'))){const db=this.db(key);try{db.prepare("UPDATE attachments SET status='download_interrupted',error='上次下载中断，原图尚未保存' WHERE status='pending'").run();}finally{db.close();}}}}}
 folder(key){const m=/^private:([1-9]\d*)(?:#([a-z0-9_-]{1,32}))?$/.exec(String(key));if(!m)throw Error('归档只接受真实QQ私聊key');return path.join(this.root,'private-'+m[1]+(m[2]?'--'+m[2]:''));}
 db(key){const dir=this.folder(key);fs.mkdirSync(dir,{recursive:true});if(fs.lstatSync(dir).isSymbolicLink())throw Error('拒绝归档目录链接');const file=path.join(dir,'archive.sqlite3');if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('拒绝归档数据库链接');const db=new DatabaseSync(file);db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,direction TEXT NOT NULL,sender TEXT NOT NULL,time INTEGER NOT NULL,text TEXT NOT NULL,segments TEXT NOT NULL,source TEXT NOT NULL); CREATE INDEX IF NOT EXISTS message_time ON messages(time); CREATE VIRTUAL TABLE IF NOT EXISTS message_search USING fts5(message_id UNINDEXED,terms); CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,message_id TEXT NOT NULL,kind TEXT NOT NULL,label TEXT NOT NULL,status TEXT NOT NULL,mime_type TEXT,size INTEGER DEFAULT 0,sha256 TEXT,file_name TEXT,error TEXT); CREATE INDEX IF NOT EXISTS attachment_message ON attachments(message_id);');return db;}
 record(key,{id,direction='incoming',sender='',time=Date.now(),text='',segments=[],media=[],source='live'},fetchMedia){if(!this.enabled||!String(key).startsWith('private:'))return null;const db=this.db(key);const messageId=String(id||randomUUID()).slice(0,250);try{db.exec('BEGIN');const r=db.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?,?,?)').run(messageId,direction,String(sender).slice(0,200),Number(time)||Date.now(),String(text).slice(0,64000),JSON.stringify(segments.slice(0,512)),source);if(!r.changes){db.exec('COMMIT');return {id:messageId,duplicate:true};}db.prepare('INSERT INTO message_search(message_id,terms) VALUES(?,?)').run(messageId,archiveTerms(text).join(' '));const jobs=[];for(const item of media.slice(0,20)){const aid=randomUUID();const face=item.kind==='face';const kind=face?'face':(String(item.subType)==='1'||/表情/.test(String(item.summary||''))?'sticker':'image');const label=face?'QQ表情#'+String(item.faceId||''):String(item.summary||'').slice(0,300);db.prepare('INSERT INTO attachments(id,message_id,kind,label,status) VALUES(?,?,?,?,?)').run(aid,messageId,kind,label,face?'face_id_recorded':'pending');if(!face)jobs.push({key,aid,item,fetchMedia});}db.exec('COMMIT');for(const job of jobs){if(this.queue.length>=500)this.updateAttachment(key,job.aid,{status:'queue_full',error:'后台图片队列已满，未下载'});else this.queue.push(job);}this.pump();return {id:messageId,duplicate:false};}catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{db.close();}}
 updateAttachment(key,id,patch){const db=this.db(key);try{db.prepare('UPDATE attachments SET status=?,mime_type=?,size=?,sha256=?,file_name=?,error=? WHERE id=?').run(patch.status,patch.mimeType||null,patch.size||0,patch.sha256||null,patch.fileName||null,patch.error||null,id);}finally{db.close();}}
 async saveMedia(job){try{const image=job.item.buffer?{buffer:job.item.buffer}:await job.fetchMedia?.(job.item);const buffer=image?.buffer;if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>this.maxMediaBytes||!looksLikeImageBuffer(buffer))throw Error('没有取得有效或大小合规的图片');const [mimeType,ext]=imageMime(buffer);const sha=createHash('sha256').update(buffer).digest('hex');const folder=path.join(this.folder(job.key),'media');fs.mkdirSync(folder,{recursive:true});if(fs.lstatSync(folder).isSymbolicLink())throw Error('拒绝图片目录链接');const fileName=sha+'.'+ext;const file=path.join(folder,fileName);const exists=fs.existsSync(file);if(exists){if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink()||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==sha)throw Error('图片存储校验失败');}else{if((this.usage.get(job.key)||0)+buffer.length>this.maxAccountBytes||this.totalBytes+buffer.length>this.maxTotalBytes){this.updateAttachment(job.key,job.aid,{status:'quota_full',error:'图片归档容量已满，文字和图片元数据仍保留'});return;}fs.writeFileSync(file,buffer,{flag:'wx',mode:0o600});this.usage.set(job.key,(this.usage.get(job.key)||0)+buffer.length);this.totalBytes+=buffer.length;}this.updateAttachment(job.key,job.aid,{status:'saved',mimeType,size:buffer.length,sha256:sha,fileName});}catch{this.updateAttachment(job.key,job.aid,{status:'download_failed',error:'下载失败或图片校验未通过，尚未保存原图'});}}
 pump(){while(this.active<2&&this.queue.length){const job=this.queue.shift();this.active++;void this.saveMedia(job).catch(()=>this.onError()).finally(()=>{this.active--;this.pump();if(!this.active&&!this.queue.length)for(const done of this.waiters.splice(0))done();});}}
 idle(){return !this.active&&!this.queue.length?Promise.resolve():new Promise(r=>this.waiters.push(r));}
 attachments(db,id){return db.prepare('SELECT id,kind,label,status,mime_type AS mimeType,size,sha256,error FROM attachments WHERE message_id=?').all(id);}
 search(key,query='',limit=12){this.folder(key);if(!fs.existsSync(path.join(this.folder(key),'archive.sqlite3')))return {ok:true,scope:key,messages:[]};const db=this.db(key);try{limit=Math.max(1,Math.min(30,Number(limit)||12));let terms=archiveTerms(String(query).slice(0,1000));if(terms.some(t=>t.length>1))terms=terms.filter(t=>t.length>1);const q=terms.slice(0,32).map(t=>'"'+t.replaceAll('"','""')+'"').join(' OR ');const rows=q?db.prepare('SELECT m.* FROM message_search JOIN messages m ON m.id=message_search.message_id WHERE message_search MATCH ? ORDER BY bm25(message_search),m.time DESC LIMIT ?').all(q,limit):db.prepare('SELECT * FROM messages ORDER BY time DESC LIMIT ?').all(limit);return {ok:true,scope:key,messages:rows.map(m=>({id:m.id,direction:m.direction,sender:m.sender,time:m.time,text:m.text.slice(0,4000),source:m.source,attachments:this.attachments(db,m.id)}))};}finally{db.close();}}
 // 日记整理按时间窗口读取原文。asc 用于增量处理（不跳过同时间的消息），desc 用于取最近原文。
 list(key,{after=0,until=Date.now(),limit=50,desc=false}={}){this.folder(key);if(!this.enabled)return [];if(!fs.existsSync(path.join(this.folder(key),'archive.sqlite3')))return [];const db=this.db(key);try{const n=Math.max(1,Math.min(500,Number(limit)||50));const order=desc?'time DESC, rowid DESC':'time ASC, rowid ASC';const rows=db.prepare(`SELECT * FROM messages WHERE time>=? AND time<=? ORDER BY ${order} LIMIT ?`).all(Number(after)||0,Number(until)||Date.now(),n);const out=rows.map(m=>({id:m.id,direction:m.direction,sender:m.sender,time:m.time,text:m.text.slice(0,4000),source:m.source}));
  // 同一收发可能同时存在旧版 legacy 补录和带 message_id 的新记录（时间差几毫秒），
  // 去重后再给日记/上下文，避免同一句话被当成两条。250ms 内同方向同文本视为同一条。
  const seen=new Set();const deduped=out.filter(m=>{const k=m.direction+'|'+m.text+'|'+Math.floor(Number(m.time)/250);if(seen.has(k))return false;seen.add(k);return true;});
  return desc?deduped.reverse():deduped;}finally{db.close();}}
 stats(key){this.folder(key);if(!this.enabled||!fs.existsSync(path.join(this.folder(key),'archive.sqlite3')))return {count:0,firstTime:0,lastTime:0};const db=this.db(key);try{const r=db.prepare('SELECT COUNT(*) AS count,MIN(time) AS firstTime,MAX(time) AS lastTime FROM messages').get();return {count:Number(r?.count)||0,firstTime:Number(r?.firstTime)||0,lastTime:Number(r?.lastTime)||0};}finally{db.close();}}
 image(key,attachmentId){const db=this.db(key);let row;try{row=db.prepare("SELECT * FROM attachments WHERE id=? AND status='saved'").get(String(attachmentId));}finally{db.close();}if(!row||!/^[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(row.file_name||''))throw Error('当前QQ没有这张已归档图片');const file=path.join(this.folder(key),'media',row.file_name);if(!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('归档图片无效');const b=fs.readFileSync(file);if(b.length>this.maxMediaBytes||createHash('sha256').update(b).digest('hex')!==row.sha256)throw Error('归档图片校验失败');return {ok:true,mimeType:row.mime_type,data:b.toString('base64')};}
 // 受信管理环境的跨角色检索：只读打开多个运行目录（主目录=零零，runtime/*=其他角色）的档案库。
 // 调用方必须先通过管理员身份校验；本方法本身不做权限判断，只返回带来源归属的结果。
 static searchAcross(roots, query='', limit=20) {
   const terms = archiveTerms(String(query || '').slice(0, 1000));
   const q = terms.filter((t) => t.length > 1).slice(0, 32).map((t) => '"' + t.replaceAll('"', '""') + '"').join(' OR ');
   const out = [];
   for (const entry of roots) {
     const base = path.join(entry.root, 'state', 'conversation-archive');
     if (!fs.existsSync(base)) continue;
     for (const dir of fs.readdirSync(base, { withFileTypes: true })) {
       const m = /^private-([1-9]\d*)(?:--([a-z0-9_-]{1,32}))?$/.exec(dir.name);
       if (!m || !dir.isDirectory()) continue;
       const file = path.join(base, dir.name, 'archive.sqlite3');
       if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) continue;
       let db = null;
       try { db = new DatabaseSync(file, { readOnly: true }); } catch { continue; }
       try {
         const rows = q
           ? db.prepare('SELECT m.* FROM message_search JOIN messages m ON m.id=message_search.message_id WHERE message_search MATCH ? ORDER BY bm25(message_search),m.time DESC LIMIT ?').all(q, Math.max(1, Math.min(40, Number(limit) || 20)))
           : db.prepare('SELECT * FROM messages ORDER BY time DESC LIMIT ?').all(Math.max(1, Math.min(40, Number(limit) || 20)));
         for (const row of rows) {
           out.push({
             botRole: entry.botRole || '',
             botQQ: entry.botQQ || '',
             key: 'private:' + m[1] + (m[2] ? '#' + m[2] : ''),
             contactId: m[1],
             persona: m[2] || '',
             id: row.id,
             direction: row.direction,
             sender: row.sender,
             time: row.time,
             text: String(row.text || '').slice(0, 4000),
             source: row.source
           });
         }
       } catch {
         // 单个档案库损坏/正在整理时跳过，不影响其他来源；完整性在返回结果里如实反映。
       } finally { try { db?.close(); } catch {} }
     }
   }
   out.sort((a, b) => b.time - a.time);
   return { ok: true, query: String(query || ''), scope: 'all_saved_archives', messages: out.slice(0, Math.max(1, Math.min(60, Number(limit) || 20))) };
 }
 incoming(key,event,fetchMedia){const parts=Array.isArray(event.message)?event.message:[];const segments=parts.map(s=>{const d=s.data||{};if(s.type==='text')return {type:'text',text:String(d.text||'').slice(0,64000)};if(s.type==='face')return {type:'face',id:String(d.id||'')};if(s.type==='image')return {type:'image',summary:String(d.summary||''),subType:String(d.subType??d.sub_type??'')};if(s.type==='reply'||s.type==='at')return {type:s.type,id:String(d.id??d.qq??'')};return {type:String(s.type||'unknown')};});const media=parts.filter(s=>s.type==='image'||s.type==='face').map(s=>({kind:s.type,file:String(s.data?.file||''),url:String(s.data?.url||''),faceId:String(s.data?.id||''),summary:String(s.data?.summary||''),subType:String(s.data?.subType??s.data?.sub_type??'')}));const text=segments.map(s=>s.type==='text'?s.text:s.type==='face'?'[QQ表情#'+s.id+']':s.type==='image'?'['+(s.summary||'图片')+']':'['+s.type+']').join('');const timestamp=Number(event.time)*1000;return this.record(key,{id:'in:'+String(event.message_id??event.message_seq??createHash('sha256').update(String(event.user_id)+String(event.time)+JSON.stringify(segments)).digest('hex')),direction:'incoming',sender:String(event.user_id),time:Number.isFinite(timestamp)&&timestamp>0?timestamp:Date.now(),text,segments,media},fetchMedia);}
 outgoing(key,{id,text,media=[]}){return this.record(key,{id:'out:'+String(id??randomUUID()),direction:'outgoing',sender:'self',text,media},item=>Promise.resolve({buffer:item.buffer}));}
}

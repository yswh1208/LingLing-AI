import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { archiveTerms } from '../conversation-archive.js';

// Management reads the peer's real archive in read-only mode. Never creates or
// repairs a peer DB as a side effect, and never exposes this reader to peers.
export class RuntimeArchiveReader {
  constructor(root,{role,botQQ,fallback=null,legacyKey=null}={}){this.root=root;this.role=role;this.botQQ=String(botQQ||'');this.fallback=fallback;this.legacyKey=legacyKey;}
  canonicalKey(key){return String(key).replace(/#xiayizhou$/,'');}
  folder(key){const m=/^private:([1-9]\d*)$/.exec(this.canonicalKey(key));if(!m)throw Error('管理读取仅支持真实私聊');return path.join(this.root,'state/conversation-archive','private-'+m[1]);}
  open(key){const dir=this.folder(key),file=path.join(dir,'archive.sqlite3');if(!fs.existsSync(file))return null;if(fs.lstatSync(dir).isSymbolicLink()||fs.lstatSync(file).isSymbolicLink())throw Error('拒绝链接档案');return new DatabaseSync(file,{readOnly:true});}
  contacts(){const base=path.join(this.root,'state/conversation-archive');if(!fs.existsSync(base))return [];let states={};try{states=JSON.parse(fs.readFileSync(path.join(this.root,'state/social-v2.json'),'utf8')).conversations||{};}catch{}
    return fs.readdirSync(base,{withFileTypes:true}).filter(d=>d.isDirectory()&&/^private-\d+$/.test(d.name)&&fs.existsSync(path.join(base,d.name,'archive.sqlite3'))).map(d=>{const id=d.name.slice(8),key='private:'+id,st=states[key]||{},incoming=(st.recentMessages||[]).filter(m=>!m.isSelf).at(-1);return {key,name:String(st.name||st.nickname||incoming?.sender||id),aliases:id==='9001000008'?['联系人甲']:[]};});}
  search(key,query='',limit=12){const db=this.open(key);if(!db)return this.fallback?.search(this.legacyKey||key,query,limit)||{ok:true,scope:this.canonicalKey(key),messages:[]};try{
    let terms=archiveTerms(String(query).slice(0,1000));if(terms.some(t=>t.length>1))terms=terms.filter(t=>t.length>1);
    const q=terms.slice(0,32).map(t=>'"'+t.replaceAll('"','""')+'"').join(' OR '),n=Math.max(1,Math.min(30,Number(limit)||12));
    const rows=q?db.prepare('SELECT m.* FROM message_search JOIN messages m ON m.id=message_search.message_id WHERE message_search MATCH ? ORDER BY bm25(message_search),m.time DESC LIMIT ?').all(q,n):db.prepare('SELECT * FROM messages ORDER BY time DESC LIMIT ?').all(n);
    return {ok:true,scope:this.canonicalKey(key),messages:rows.map(m=>({id:m.id,direction:m.direction,sender:m.sender,time:m.time,text:String(m.text).slice(0,4000),source:m.source,botRole:this.role,botQQ:this.botQQ,attachments:db.prepare('SELECT id,kind,label,status,mime_type AS mimeType,size,sha256,error FROM attachments WHERE message_id=?').all(m.id)}))};
  }finally{db.close();}}
  list(key,{after=0,until=Date.now(),limit=50,desc=false}={}){const db=this.open(key);if(!db)return this.fallback?.list(this.legacyKey||key,{after,until,limit,desc})||[];try{const rows=db.prepare('SELECT id,direction,sender,time,text,source FROM messages WHERE time>=? AND time<=? ORDER BY time '+(desc?'DESC':'ASC')+',rowid '+(desc?'DESC':'ASC')+' LIMIT ?').all(Number(after)||0,Number(until)||Date.now(),Math.max(1,Math.min(500,Number(limit)||50)));return desc?rows.reverse():rows;}finally{db.close();}}
  image(key,id){const db=this.open(key);if(!db){if(this.fallback)return this.fallback.image(this.legacyKey||key,id);throw Error('没有当前角色档案');}let row;try{row=db.prepare("SELECT * FROM attachments WHERE id=? AND status='saved'").get(String(id));}finally{db.close();}
    if(!row||!/^[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(row.file_name||''))throw Error('当前角色没有这张已保存图片');
    const folder=path.join(this.folder(key),'media'),file=path.join(folder,row.file_name);
    if(fs.lstatSync(folder).isSymbolicLink()||!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('归档图片无效');
    const b=fs.readFileSync(file);if(b.length>8*1024*1024||createHash('sha256').update(b).digest('hex')!==row.sha256)throw Error('归档图片校验未通过');
    return {ok:true,mimeType:row.mime_type,data:b.toString('base64')};}
}

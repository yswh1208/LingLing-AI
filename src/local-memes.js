import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_BYTES=5*1024*1024;
function catalog(root) {
  const base=path.join(root,'assets','lingling-memes');
  const file=path.join(base,'catalog.json');
  if(!fs.existsSync(file))return {base,entries:[]};
  const data=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(!Array.isArray(data.entries))throw Error('本地表情目录格式不正确');
  return {base,entries:data.entries};
}
export function mergeLocalMemeEntries(root, existing) {
  const byId=new Map(existing.map(e=>[e.id,e]));
  for(const entry of catalog(root).entries) {
    if(!/^lingling-[a-z]+$/.test(entry.id) || !entry.caption)continue;
    const previous=byId.get(entry.id)||{};
    byId.set(entry.id,{...previous,id:entry.id,resId:entry.id,url:'',source:'manual',
      desc:entry.caption,localNote:previous.localNote||entry.caption,tags:previous.tags?.length?previous.tags:entry.tags||[],
      usage:entry.usage||'',useCount:previous.useCount||0,lastUsedAt:previous.lastUsedAt||0});
  }
  return [...byId.values()];
}
export function readLocalMeme(root,id,{preview=false}={}) {
  if(!String(id).startsWith('lingling-'))return null;
  const {base,entries}=catalog(root);
  const entry=entries.find(e=>e.id===id);
  if(!entry)throw Error('该本地表情不在已导入目录中');
  const filename=preview?entry.preview:entry.file;
  if(typeof filename!=='string'||!/^[a-z0-9_.-]+\.(png|jpe?g|gif|webp)$/i.test(filename))throw Error('本地表情文件名不合法');
  const file=fs.realpathSync(path.join(base,filename));
  const relative=path.relative(fs.realpathSync(base),file);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('本地表情路径超出素材目录');
  const stat=fs.statSync(file);
  if(!stat.isFile()||stat.size<=0||stat.size>MAX_BYTES)throw Error('本地表情文件大小不合法');
  const buffer=fs.readFileSync(file);
  const expected=preview?entry.previewSha256:entry.sha256;
  if(crypto.createHash('sha256').update(buffer).digest('hex')!==expected)throw Error('本地表情校验失败');
  let mimeType='';
  if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))mimeType='image/png';
  else if(buffer[0]===255&&buffer[1]===216&&buffer[2]===255)mimeType='image/jpeg';
  else if(/^GIF8[79]a$/.test(buffer.subarray(0,6).toString('ascii')))mimeType='image/gif';
  else if(buffer.subarray(0,4).toString('ascii')==='RIFF'&&buffer.subarray(8,12).toString('ascii')==='WEBP')mimeType='image/webp';
  if(!mimeType)throw Error('不支持的本地表情图片类型');
  return {buffer,mimeType};
}
export function createMemeLimiter() {
  const pending=new Set(), committed=new Map();
  return {
    reserve(key,st,turnAt,stickerId,settings={},now=Date.now()) {
      if(settings.unrestricted===true)return {commit(){},release(){}};
      const records=(st.recentMessages||[]).filter(m=>m?.isSelf&&m.sticker&&Number(m.time)<=now);
      const currentTurn=Number(turnAt)||0;
      const turnKey=currentTurn?key+':'+currentTurn:'';
      const error=message=>{const e=new Error(message);e.statusCode=429;return e;};
      if(pending.has(key))throw error('同一次回应最多一张表情，请等待上一张发送完成');
      if(turnKey&&(committed.has(turnKey)||records.some(m=>Number(m.time)>=currentTurn)))throw error('这一轮已经发表情了，不要继续配图');
      const cooldown=Math.max(0,Number(settings.minIntervalMs??90000));
      const latest=Math.max(0,...records.map(m=>Number(m.time)||0));
      if(latest&&now-latest<cooldown)throw error('刚用过表情，先正常聊几句');
      const hour=records.filter(m=>now-Number(m.time)<3600000);
      if(hour.length>=Number(settings.maxPerHour??6))throw error('这一小时表情已经够多，先用文字');
      if(records.some(m=>m.sticker?.id===stickerId&&now-Number(m.time)<600000))throw error('最近用过这张表情，换一张或不配图');
      pending.add(key);
      return {
        commit() {if(turnKey){committed.set(turnKey,now);while(committed.size>200)committed.delete(committed.keys().next().value);}},
        release() {pending.delete(key);}
      };
    }
  };
}

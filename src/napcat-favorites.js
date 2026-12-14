import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {looksLikeImageBuffer} from './safe-fetch.js';

function dataOf(response, action) {
  if(response?.status!=='ok'||response?.retcode!==0)throw Error(action+' 失败：'+(response?.wording||response?.retcode||'无有效响应'));
  const data=response.data;
  if(data&&typeof data==='object'&&'result' in data&&!['0',0,null,undefined].includes(data.result))throw Error(action+' 未成功：'+String(data.errMsg||data.result));
  return data;
}
export function trustedFavoriteFile(root,buffer) {
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>4*1024*1024||!looksLikeImageBuffer(buffer))throw Error('收藏内容不是受支持的有限大小图片');
  const directory=path.join(root,'state','collected-memes');
  fs.mkdirSync(directory,{recursive:true});
  const realRoot=fs.realpathSync(root),realDirectory=fs.realpathSync(directory);
  const relative=path.relative(realRoot,realDirectory);
  if(relative.startsWith('..')||path.isAbsolute(relative))throw Error('收藏缓存目录越界');
  const sha=crypto.createHash('sha256').update(buffer).digest('hex');
  const md5=crypto.createHash('md5').update(buffer).digest('hex');
  const ext=buffer[0]===137?'png':buffer[0]===255?'jpg':buffer.toString('ascii',0,3)==='GIF'?'gif':'webp';
  const file=path.join(realDirectory,sha+'.'+ext);
  try {fs.writeFileSync(file,buffer,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||!fs.readFileSync(file).equals(buffer))throw Error('收藏缓存校验失败');
  return {file,md5,sha};
}
export async function addNapcatFavorite(root,buffer,remark,request,assertAllowed=()=>{}) {
  const image=trustedFavoriteFile(root,buffer);
  const list=async()=>{const rows=dataOf(await request('fetch_custom_face_detail',{count:200}),'读取QQ收藏');if(!Array.isArray(rows))throw Error('QQ收藏列表结构异常');return rows;};
  let entry=(await list()).find(x=>String(x.md5||'').toLowerCase()===image.md5);
  const existed=!!entry;
  if(!entry){
    assertAllowed();
    dataOf(await request('add_custom_face',{file:image.file,md5:image.md5,file_size:buffer.length,file_name:path.basename(image.file),is_origin:true}),'收藏图片');
    for(let attempt=0;attempt<4;attempt++){
      if(attempt)await new Promise(resolve=>setTimeout(resolve,700));
      entry=(await list()).find(x=>String(x.md5||'').toLowerCase()===image.md5);
      if(entry)break;
    }
  }
  if(!entry)throw Error('QQ已接受收藏请求，但列表中尚未核验到图片；请稍后查收藏，不能声称已完成');
  const caption=String(remark||'').trim().slice(0,20);
  if(caption&&entry.resId&&entry.emoId!==undefined){
    assertAllowed();
    try {
      dataOf(await request('set_custom_face_desc',{emoji_id:Number(entry.emoId),res_id:String(entry.resId),md5:String(entry.md5),desc:caption}),'收藏备注');
      entry={...entry,desc:caption};
    }catch{ /* 收藏已经实测确认，备注失败不重复上传；调用方仍可保存本地笔记。 */ }
  }
  return {entry,existed,emojiId:String(entry.resId||entry.emoji_id||entry.emoId),md5:image.md5};
}

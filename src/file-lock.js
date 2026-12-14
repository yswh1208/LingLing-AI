import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
// PID 复用会让“持有者还活着”误判，超过这个时长就当作陈旧锁清理（正常任务不会跑这么久）。
const STALE_MS = 2 * 60 * 60 * 1000;
export async function withFileLock(file,work,{timeoutMs=5000}={}){
 fs.mkdirSync(path.dirname(file),{recursive:true});const tag=crypto.randomUUID(),start=Date.now();
 while(true){
  try{const fd=fs.openSync(file,'wx');try{fs.writeFileSync(fd,JSON.stringify({pid:process.pid,tag,at:Date.now()}));}finally{fs.closeSync(fd);}break;}
  catch(e){if(e.code!=='EEXIST')throw e;
   let holder;try{holder=JSON.parse(fs.readFileSync(file,'utf8'));}catch{}
   const age=Date.now()-(Number(holder?.at)||0);
   if(holder?.pid && age>STALE_MS){try{if(JSON.parse(fs.readFileSync(file,'utf8')).tag===holder.tag)fs.unlinkSync(file);}catch{}continue;}
   if(holder?.pid){let dead=false;try{process.kill(Number(holder.pid),0);}catch(err){dead=err.code==='ESRCH';}
    if(dead){try{if(JSON.parse(fs.readFileSync(file,'utf8')).tag===holder.tag)fs.unlinkSync(file);}catch{}continue;}}
   if(Date.now()-start>=timeoutMs)throw Error('任务正在执行或上次锁状态需要检查，请稍后再试');await wait(50);
  }
 }
 try{return await work();}finally{try{if(JSON.parse(fs.readFileSync(file,'utf8')).tag===tag)fs.unlinkSync(file);}catch{}}
}

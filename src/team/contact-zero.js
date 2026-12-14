import fs from 'node:fs';import path from 'node:path';import {withFileLock} from '../file-lock.js';
export const ZERO_QQ='9001000001';
export async function contactZero({root,role,key,ownerQQ,groupId,text,requestId,dryRun=false,send,now=Date.now()}){
 if(!['feiyu','xiayizhou'].includes(role))throw Error('仅大肥鱼和夏以昼使用联系零零入口');
 if(!['private:'+ownerQQ,'private:'+ZERO_QQ,groupId?'group:'+groupId:''].includes(key))throw Error('仅管理员、零零直接会话或管理群可使用此入口');
 text=String(text||'').trim();requestId=String(requestId||'').trim();
 if(!text||text.length>2000||!requestId||requestId.length>100)throw Error('需要1至2000字消息与稳定请求编号');
 if(dryRun)return {ok:true,dryRun:true,recipient:ZERO_QQ,role,canSend:true};
 const file=path.join(root,'state/team/contact-zero.json');
 return withFileLock(file+'.lock',async()=>{
  let rows=[];try{rows=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
  const save=()=>{fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+process.pid+'.tmp';fs.writeFileSync(tmp,JSON.stringify(rows.slice(-200),null,2));fs.renameSync(tmp,file);};
  const old=rows.find(r=>r.requestId===requestId&&r.key===key);
  if(old)return {ok:old.status==='sent',duplicate:true,status:old.status,messageId:old.messageId||null,recipient:ZERO_QQ};
  const receipt={requestId,key,at:now,status:'uncertain'};rows.push(receipt);save();
  try{const result=await send(ZERO_QQ,text);receipt.messageId=result?.message_id?String(result.message_id):null;receipt.status=receipt.messageId?'sent':'uncertain';save();return {ok:receipt.status==='sent',recipient:ZERO_QQ,status:receipt.status,messageId:receipt.messageId,note:receipt.status==='sent'?'消息已发送，不代表零零已读取或执行':'发送结果不确定，不自动重发'};}
  catch{save();return {ok:false,status:'uncertain',recipient:ZERO_QQ,error:'发送结果待核对，禁止重复发送同一请求'};}
 });
}

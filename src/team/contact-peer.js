import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../file-lock.js';
import { accountByRole, accountByQQ } from './accounts.js';

// 主号开关：state/team/peer-policy.json 的 { enabled: false } 会让队友私聊双向停摆。
// 三个实例共用仓库根目录这一份，所以 feiyu/xiayizhou 运行时要先回到根。
export function peerPolicyFile(root) {
  const base = path.basename(String(root));
  const repo = base === 'feiyu' || base === 'xiayizhou' ? path.resolve(String(root), '..', '..') : String(root);
  return path.join(repo, 'state', 'team', 'peer-policy.json');
}

export function readPeerPolicy(root) {
  try {
    const data = JSON.parse(fs.readFileSync(peerPolicyFile(root), 'utf8').replace(/^\uFEFF/, ''));
    return { enabled: data.enabled !== false, updatedAt: data.updatedAt || '', by: data.by || '' };
  } catch {
    return { enabled: true, updatedAt: '', by: '' };
  }
}

// The caller's token authorizes the source conversation, never another agent's token.
// Recipients are fixed team accounts; this is not an arbitrary cross-contact send.
export async function contactPeer({root, role, key, ownerQQ, groupId, to, text, requestId, dryRun=false, send, now=Date.now()}) {
  const sender=accountByRole(role), recipient=accountByRole(to);
  if(!sender||!recipient||sender.qq===recipient.qq) throw Error('请选择另一个已登记的队友');
  const match=/^private:([1-9]\d*)$/.exec(String(key));
  if(!(match&&(match[1]===String(ownerQQ)||accountByQQ(match[1])))&&key!=='group:'+String(groupId||'')) throw Error('请在管理员、队友私聊或管理群中联系队友');
  if(!readPeerPolicy(root).enabled) throw Error('百合通道已关闭：主号发 /百合 on 才能继续');
  text=String(text||'').trim();requestId=String(requestId||'').trim();
  if(!text||text.length>2000||!requestId||requestId.length>100) throw Error('需要1至2000字消息与稳定请求编号');
  if(dryRun) return {ok:true,dryRun:true,from:sender.role,to:recipient.role,recipient:recipient.qq,canSend:true};
  const file=path.join(root,'state/team/contact-peer.json');
  return withFileLock(file+'.lock',async()=>{
    let rows=[];try{rows=JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e;}
    const save=()=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+process.pid+'.tmp';fs.writeFileSync(temp,JSON.stringify(rows.slice(-1000),null,2));fs.renameSync(temp,file);};
    const old=rows.find(r=>r.role===role&&r.key===key&&r.requestId===requestId);
    if(old){if(old.to!==to||old.text!==text)throw Error('同一请求编号不能改变队友或消息');return {ok:old.status==='sent',duplicate:true,status:old.status,messageId:old.messageId||null,recipient:recipient.qq};}
    const receipt={role,key,to,text,requestId,at:now,status:'uncertain'};rows.push(receipt);save();
    try{const result=await send(recipient.qq,text);receipt.messageId=result?.message_id!=null?String(result.message_id):null;receipt.status=receipt.messageId?'sent':'uncertain';save();return {ok:receipt.status==='sent',status:receipt.status,from:role,to,recipient:recipient.qq,messageId:receipt.messageId,note:'sent仅代表QQ发送成功，不代表队友已读取或执行'};}
    catch{save();return {ok:false,status:'uncertain',recipient:recipient.qq,error:'发送结果待核对，请勿重复发送同一请求'};}
  });
}

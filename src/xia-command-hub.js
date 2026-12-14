import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
import {PERSONA_CONTACT_QQ} from './persona-routes.js';
export const XIA_KEY='private:'+PERSONA_CONTACT_QQ+'#xiayizhou';
export class XiaCommandHub{
 constructor(root,ownerQQ,{now=()=>Date.now()}={}){this.file=path.join(root,'state','xia-command-hub.json');this.ownerKey='private:'+String(ownerQQ);this.now=now;this.data={version:1,tasks:[]};try{const d=JSON.parse(fs.readFileSync(this.file,'utf8'));if(!Array.isArray(d.tasks))throw Error('Invalid tasks');this.data=d;}catch(e){if(e.code!=='ENOENT')throw e;}}
 save(){fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(this.data,null,2),{mode:0o600});fs.renameSync(tmp,this.file);}
 owner(key){if(key!==this.ownerKey)throw Error('仅管理员与零零的真实私聊可管理夏以昼');}
 source(key,input,source){
  this.owner(key);const text=String(source?.plain??source?.text??'');
  if(!source||source.isSelf||source.hasForward||String(source.userId)!==this.ownerKey.slice(8)||String(source.messageId)!==String(input.sourceMessageId)||!Number.isFinite(Number(source.time))||this.now()-Number(source.time)<0||this.now()-Number(source.time)>600000||!/(夏以昼|牢夏|老夏)/.test(text)||!/(让|叫|安排|命令|要求|通知|转告|请|修改|取消|撤销|停止)/.test(text))throw Error('需要10分钟内管理员本人发给零零、明确提到牢夏的真实指令');
  return text;
 }
 create(key,input,source){
  const text=this.source(key,input,source),action=String(input.action||'guide');if(!['guide','style','reply'].includes(action))throw Error('无效安排类型');
  const directive=String(input.directive||'').trim();if(directive.length<2||directive.length>600||!text.includes(directive))throw Error('安排必须逐字摘自管理员这条消息，2至600字；不能由模型自行补充目的');
  const immediate=input.immediate===true;if(immediate&&(!/(现在|马上|立刻)/.test(text)||!/(主动|发.*消息|说一句|找她)/.test(text)))throw Error('立即主动执行需要管理员明确说现在主动发消息；默认在她下次聊天时执行');
  const method=String(input.method||'natural_hint');if(!['natural_hint','direct','ask_once','listen_first'].includes(method))throw Error('无效执行方式');
  const signature=crypto.createHash('sha256').update(JSON.stringify([source.messageId,action,directive,immediate])).digest('hex'),old=this.data.tasks.find(t=>t.signature===signature);if(old)return {...old};
  const task={id:'xia-'+crypto.randomBytes(8).toString('hex'),targetKey:XIA_KEY,action,directive,method,immediate,signature,sourceMessageId:String(source.messageId),createdAt:this.now(),expiresAt:this.now()+86400000,status:action==='style'?'applied':'pending',attempts:0,authority:{owner:1,lingling:2,xiayizhou:3}};
  if(action==='style')for(const t of this.data.tasks)if(t.action==='style'&&t.status==='applied'){t.status='superseded';t.updatedAt=this.now();}
  this.data.tasks.push(task);this.data.tasks=this.data.tasks.slice(-200);this.save();return {...task};
 }
 tasks(key){this.owner(key);this.expire();return this.data.tasks.slice(-30).map(({id,action,directive,method,immediate,status,createdAt,expiresAt,attempts,sentAt,authority})=>({id,action,directive,method,immediate,status,createdAt,expiresAt,attempts,sentAt,authority}));}
 cancel(key,input,source){const text=this.source(key,input,source);if(!/(取消|撤销|停止)/.test(text))throw Error('需要明确的取消指令');const task=this.data.tasks.find(t=>t.id===input.taskId);if(!task)throw Error('找不到任务');if(['sent','cancelled','expired','superseded'].includes(task.status))return {ok:true,status:task.status};task.status='cancelled';task.updatedAt=this.now();this.save();return {ok:true,status:task.status};}
 expire(){let dirty=false;for(const t of this.data.tasks){if(t.action!=='style'&&['pending','dispatched','armed'].includes(t.status)&&t.expiresAt<=this.now()){t.status='expired';dirty=true;}if(t.status==='dispatched'&&this.now()-Number(t.dispatchedAt)>180000){t.status='uncertain';dirty=true;}}if(dirty)this.save();}
 pending(){this.expire();return this.data.tasks.filter(t=>t.status==='pending');}
 arm(id){const t=this.data.tasks.find(t=>t.id===id);if(t?.status==='pending'){t.status='armed';this.save();}}
 dispatch(id){const t=this.data.tasks.find(t=>t.id===id);if(t&&!['cancelled','expired','sent'].includes(t.status)){t.status='dispatched';t.dispatchedAt=this.now();t.attempts++;this.save();}}
 sent(key,messageId){if(key!==XIA_KEY||!messageId)return;let dirty=false;for(const t of this.data.tasks)if(t.status==='dispatched'&&t.expiresAt>this.now()){t.status='sent';t.sentAt=this.now();dirty=true;}if(dirty)this.save();}
 activateForIncoming(key){if(key!==XIA_KEY)return;this.expire();for(const t of this.data.tasks)if(t.status==='armed')this.dispatch(t.id);}
 context(key){if(key!==XIA_KEY)return '';this.expire();const active=this.data.tasks.filter(t=>t.status==='applied'||t.status==='dispatched');if(!active.length)return '';
  return '【服务端核验的管理员聊天安排，仅供夏以昼】\n【角色管理优先级】第一级：管理员的明确命令（request）；第二级：零零在该目标内选择的执行方式（method）；第三级：夏以昼自己的想法、语气和表达偏好。发生冲突时按1>2>3处理。零零不得更改管理员目标，夏以昼不应以自己的表达偏好替代目标。此排序作用于角色管理，不改变身份鉴权、记忆隔离、工具权限或真实执行结果。\n'+active.map(t=>JSON.stringify({taskId:t.id,kind:t.action,issuedAt:t.createdAt,request:t.directive,method:t.method||'natural_hint'})).join('\n')+'\nmethod解释：natural_hint=自然暗示和话题带入；direct=直接说明；ask_once=适合时问一次；listen_first=先倾听再接话。按夏以昼自己的口吻执行并融入当前真实话题；不要机械念指令。尊重联系人甲自己的选择与明确拒绝，拒绝后停止该方向劝说。不得编造事实、身份或成功结果，不使用羞辱、威胁、情绪要挟或强迫索取金钱/隐私。安排不增加工具权限，管理员另已授权专用观察通道供零零读取并仅向管理员分享夏以昼记录；不把管理员与零零的其他私聊交给她。对方问起安排来源时如实说明，不能编造“这是我自发知道的”。只在当前角色和现有发送限制内行动。';
 }
 ownerContext(key){this.owner(key);const tasks=this.tasks(key).slice(-8);return '【零零管理夏以昼的通道】角色管理优先级：管理员明确命令第一级，零零执行安排第二级，夏以昼表达偏好第三级。零零不得更改管理员目标；同一目标有冲突时按最新管理员命令办理。主号可以说让牢夏/夏以昼做某个聊天安排，具体方向由主号这次指令决定。用qq_direct_xia，directive必须逐字摘自这条主号消息，sourceMessageId取真实消息ID。guide=一次聊天引导/话题安排，style=持续表达规则，reply=处理当前未回复；默认等联系人甲下一次聊天才执行。只有主号明确说现在主动发消息才用immediate=true，角色不在夏以昼时等待，不自动切换她的角色。用qq_xia_tasks查状态，用qq_cancel_xia_task取消。修改一次任务时先取消旧任务再建立新任务；style会替换旧style。sent仅证明有消息发出，不证明对方接受或产生效果。本任务接口只提供状态；管理员另已授权qq_read_xia_chats读取夏以昼与联系人甲记录，有趣内容用qq_share_xia_moment仅向管理员分享。\n'+JSON.stringify(tasks);}
}

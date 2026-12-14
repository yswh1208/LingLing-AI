import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';
const RULES=[[/太像机器人|人机味|别这样说话/,'natural','先接当前话题，用短而具体的口语，不复述、不加服务邀约。'],[/太油了|别撩了/,'restrained','收住套路情话和霸总台词，普通自然地接话。'],[/别一直问|别老问/,'questions','这一阶段减少无必要追问，可以直接回应后停下。'],[/别训我|不想听大道理|别说教/,'lecture','先回应感受；没有明确求助时不要训话或安排任务。'],[/说短一点|太长了/,'length','普通闲聊尽量一到两句，必要信息不硬截断。'],[/别老用这个称呼|别叫我(.{1,12})/,'address','停用对方刚拒绝的称呼，改用名字或省略称呼。']];
export class PersonaExperience{
 constructor(root,{now=()=>Date.now()}={}){this.root=path.join(root,'state','persona-experience');this.now=now;}
 file(key){if(!/^private:[1-9]\d*(?:#xiayizhou)?$/.test(key))throw Error('需要受限的角色私聊key');return path.join(this.root,key.replace(':','-').replace('#','--')+'.json');}
 read(key){const f=this.file(key);try{const d=JSON.parse(fs.readFileSync(f,'utf8'));if(d.key!==key)throw Error('归属不符');return d;}catch(e){if(e.code!=='ENOENT')throw e;return {key,version:1,corrections:[],life:[]};}}
 write(key,d){fs.mkdirSync(this.root,{recursive:true});const f=this.file(key),tmp=f+'.'+crypto.randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(d,null,2),{mode:0o600});fs.renameSync(tmp,f);}
 note(key,text,{messageId='',previousReply='',cardIds=[]}={}){
  const hits=RULES.filter(([re])=>re.test(text));if(!hits.length)return [];
  const d=this.read(key);if(messageId&&d.corrections.some(r=>r.messageId===String(messageId)))return [];
  const added=hits.map(([,kind,rule])=>({id:crypto.randomUUID(),kind,rule,messageId:String(messageId),evidence:String(text).slice(0,200),previousReply:String(previousReply).slice(0,200),cardIds,at:this.now(),active:true,source:'explicit_user_feedback'}));
  d.corrections.push(...added);d.corrections=d.corrections.slice(-200);this.write(key,d);return added;
 }
 undo(key){const d=this.read(key),row=[...d.corrections].reverse().find(r=>r.active);if(!row)return false;row.active=false;row.revokedAt=this.now();this.write(key,d);return true;}
 summary(key){const d=this.read(key),date=new Date(this.now()).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});return {date,active:d.corrections.filter(r=>r.active).length,today:d.corrections.filter(r=>new Date(r.at).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'})===date).length};}
 context(key){const d=this.read(key);return d.corrections.filter(r=>r.active).slice(-6).map(r=>r.rule+(r.kind==='address'?'（用户原话：'+r.evidence+'）':'')).join('\n');}
 lifeContext(key){
  if(!key.endsWith('#xiayizhou'))return '';
  const d=this.read(key),day=new Date(this.now()).toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  let row=d.life.find(r=>r.day===day);
  if(!row){const events=['休息时间拼装飞机模型，今天只完成了机翼部分。','挑了几只脆苹果，留着休息时吃。','练习织围巾，今天只织了一小段。','在休息时间整理模型零件和工作台。'];const i=Number(day.replaceAll('-',''))%events.length;row={id:crypto.randomUUID(),day,sourceKind:'fiction_event',text:events[i],at:this.now()};d.life.push(row);d.life=d.life.slice(-30);this.write(key,d);}
  return '【夏以昼独立生活记录｜已保存的虚构日常，不是现实工具结果】'+row.day+'：'+row.text+'只在话题相关时提及，不声称是用户亲历，不编重大事件。';
 }
}

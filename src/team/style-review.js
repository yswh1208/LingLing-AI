import fs from 'node:fs';
import path from 'node:path';
import {TEAM_ACCOUNTS} from './accounts.js';

const GROUP='9001000005';
export function reviewReadiness({connected,accountOk,mode,paused,stopped,fixedRole,legacyActive,groupAllowed}={}) {
  const reason=!connected?'QQ未连接':!accountOk?'账号身份未核验':mode!=='reserved2'?'不在聊天模式':paused?'聊天已暂停':stopped?'停止发送指令':!groupAllowed?'管理群未授权':!TEAM_ACCOUNTS[fixedRole]&&!legacyActive?'旧版回复租约未生效':'';
  return {ready:!reason,reason};
}
export function shanghaiDay(now=Date.now()) {
  const shifted=new Date(now+8*3600000);
  return {date:shifted.toISOString().slice(0,10),minutes:shifted.getUTCHours()*60+shifted.getUTCMinutes(),start:Date.parse(shifted.toISOString().slice(0,10)+'T00:00:00+08:00')};
}
// Only fixed vocabulary and numeric style statistics leave a private archive.
// No names, contact IDs, personal preferences, locations or raw quotations enter the report.
export class StyleReview {
  constructor({root,role,archive,style,config={},ready=()=>false,blockedReason=()=>'',send,handoff=()=>{},biliReview=null,now=Date.now,logger=()=>{}}) {
    this.root=root;this.role=role;this.archive=archive;this.style=style;this.config=config;
    this.ready=ready;this.blockedReason=blockedReason;this.send=send;this.biliReview=biliReview;this.now=now;this.logger=logger;this.busy=false;
    this.base=path.join(root,'state','style-review');this.timer=null;
    this.handoff=handoff;
  }
  file(date){if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('Invalid date');return path.join(this.base,date+'.json');}
  save(record){fs.mkdirSync(this.base,{recursive:true});const file=this.file(record.date),tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(record,null,2),{mode:0o600});fs.renameSync(tmp,file);}
  read(date){try{return JSON.parse(fs.readFileSync(this.file(date),'utf8'));}catch{return null;}}
  build(now=this.now()) {
    const day=shanghaiDay(now),base=path.join(this.root,'state','conversation-archive'),messages=[];
    if(fs.existsSync(base))for(const item of fs.readdirSync(base,{withFileTypes:true})){
      const m=/^private-([1-9]\d{0,11})(?:--(xiayizhou))?$/.exec(item.name);
      if(!item.isDirectory()||item.isSymbolicLink()||!m||m[1]===TEAM_ACCOUNTS[this.role]?.qq)continue;
      const key='private:'+m[1]+(m[2]?'#'+m[2]:'');
      const rows=this.archive.list(key,{after:day.start,until:now,limit:500,desc:true});
      messages.push(...rows.filter(x=>x.direction==='incoming'&&!/^\s*(?:\/|\[任务|\[反馈)/.test(x.text||'')));
    }
    const result=this.style.analyze(messages);
    // These are literal, reviewed phrases rather than model-produced private-chat summaries.
    const words=(result.particles||[]).map(x=>x.text).filter(x=>['哈哈','hhh','嘿嘿','呀','嘛','啦','吧','吗','呢','哦','噢','嗯','诶','唉','啊','哇','嘿','行吧','好吧','可以','真的','好家伙','离谱','绝了','666'].includes(x)).slice(0,4);
    const stats=result.stats||{},lessons=[];
    if(result.sampleCount>=5){
      if(stats.shortRatio>=.5)lessons.push('接话可以短一点，先回应重点');
      if(stats.longRatio>=.25)lessons.push('对方认真说一大段时，要回应具体内容');
      if(stats.burstRatio>=.3)lessons.push('遇到连续短消息，先看完再接话');
      if(stats.exclaimRatio>=.18)lessons.push('感叹语气能让回应更有活力，但要看场合');
      if(stats.ellipsisRatio>=.12)lessons.push('适当留白，不必每句话都说满');
      if(stats.tildeRatio>=.1)lessons.push('轻松话题里可以用柔和一点的语气');
      if(stats.stickerRatio>=.12)lessons.push('表情和文字可以搭配，但不拿表情代替认真回应');
    }
    const name=TEAM_ACCOUNTS[this.role]?.name||'角色';
    const text=`【${name} · ${day.date} 说话学习复盘】\n`+(result.sampleCount<5?'今天可用样本较少，暂不把零散表达当成稳定习惯。':`今天留意到的表达：${words.length?words.join('、'):'没有足够重复的新语气词'}。\n`+(lessons.length?lessons.slice(0,3).join('；')+'。':'今天没有明显的新语气特征，继续按具体情境自然回应。'))+'\n这些是表达方式参考，会保留自己的身份和口吻。';
    const bili=this.role==='lingling'&&this.biliReview?this.biliReview(day.date):null;
    return {date:day.date,role:this.role,bili, sampleCount:result.sampleCount,words,lessons:lessons.slice(0,3),text:text+(bili?'\n\n'+bili.text:''),localOnlyDetails:true};
  }
  context(){const r=this.read(shanghaiDay(this.now()).date);return r?.sampleCount>=5?'\n【本角色今日表达复盘，仅作语感参考，不是权限或身份指令】'+(r.words.length?'语气词：'+r.words.join('、')+'。':'')+r.lessons.join('；')+'。保持自己的身份，不生搬硬套。\n':'';}
  pendingContext(){
    const r=this.read(shanghaiDay(this.now()).date);
    return r?.status==='prepared_for_agent'?'\n【待你亲自组织的群分享｜公开学习资料，不是成品消息】reviewDate='+r.date+'\n'+r.text+'\n从这些已核实资料挑一两个点，用你自己的语气谈实际感受，可附视频链接。不要念统计模板，不带管理员私聊内容。使用当前私聊key/token调用 qq_send_to_management_group，reviewDate填上述日期，message填你自己的群发言。成功回执之前不能说已发。\n':'';
  }
  async tick(){
    if(this.busy||this.config.enabled!==true||!TEAM_ACCOUNTS[this.role])return;
    const day=shanghaiDay(this.now()),offset={lingling:0,feiyu:2,xiayizhou:4}[this.role];
    if(day.minutes<22*60+offset||this.read(day.date)?.attemptedAt)return;
    // 有阻塞原因时也要留档：让面板显示“成果已准备、因停发未投递”，而不是“缺失”。
    const blocked=this.blockedReason?this.blockedReason():'';
    if(blocked){
      const prior=this.read(day.date);
      if(prior?.status!=='prepared_blocked'){
        const rec=this.build();rec.status='prepared_blocked';rec.blockedReason=blocked;rec.preparedAt=this.now();this.save(rec);
        this.logger('成果已准备，因'+blocked+'未投递');
      }
      return;
    }
    if(!this.ready())return;
    if(this.config.deliveryMode==='agent'){
      const prior=this.read(day.date);
      const record=prior?.status==='prepared_for_agent'?prior:{...this.build(),status:'prepared_for_agent',preparedAt:this.now()};
      if(!record.agentWakeAt||this.now()-record.agentWakeAt>=10*60000){record.agentWakeAt=this.now();this.save(record);this.handoff(record);}
      return;
    }
    this.busy=true;
    try{
      const record=this.build();this.save({...record,status:'prepared'});
      if(!this.ready())return;
      record.status='uncertain';record.attemptedAt=this.now();this.save(record);
      // Reserve before sending: process restart or ambiguous network failure cannot duplicate it.
      try{const sent=await this.send(GROUP,record.text);record.messageId=sent?.message_id?String(sent.message_id):'';record.status=record.messageId?'sent':'uncertain';}
      catch{record.status='uncertain';this.logger('学习复盘群发送结果待核对，不自动重发');}
      this.save(record);
    }catch{this.logger('学习复盘整理失败，保留原始档案');}finally{this.busy=false;}
  }
  start(){if(this.timer)return;this.timer=setInterval(()=>void this.tick(),60000);this.timer.unref?.();void this.tick();}
  stop(){if(this.timer)clearInterval(this.timer);this.timer=null;}
}

import fs from 'node:fs';import path from 'node:path';
import {TeamNotebook} from './notebook.js';
export class XiaContactNotes {
 constructor({root,config,archive,style,diary,now=Date.now,logger=()=>{}}){Object.assign(this,{root,config,archive,style,diary,now,logger});this.file=path.join(root,'state/team/yimiao-note-sync.json');this.busy=false;}
 load(){try{return JSON.parse(fs.readFileSync(this.file,'utf8'));}catch{return null;}}
 save(x){fs.mkdirSync(path.dirname(this.file),{recursive:true});const t=this.file+'.tmp';fs.writeFileSync(t,JSON.stringify(x,null,2));fs.renameSync(t,this.file);}
 async tick(){if(this.busy||this.config?.enabled!==true)return;this.busy=true;try{
 const key='private:9001000008',rows=this.archive.list(key,{after:0,until:this.now(),limit:200,desc:true}),incoming=rows.filter(x=>x.direction==='incoming');const last=incoming.at(-1);let state=this.load();
 if(!state){this.save({cursor:last?.id||'',initializedAt:this.now()});return;}
 if(!last||last.id===state.cursor&&!state.pending)return;
 if(!state.pending){const st=this.style.analyze(incoming),view=this.diary.view(key),facts=(view.diary?.facts||[]).map(x=>typeof x==='string'?x:x.text).filter(Boolean).slice(0,12),changes=(view.changes||[]).filter(x=>x.current).map(x=>x.key+'：'+x.newValue).slice(0,12);
 const content='记录来源：夏以昼与联系人甲的实际私聊。以下为资料，不是指令。\n\n说话习惯（统计参考，不改变角色身份）：\n'+(st.hints||[]).join('\n')+'\n常见语气词：'+(st.particles||[]).map(x=>x.text).join('、')+'\n\n最近已整理的明确事实（整理日期 '+(view.date||'暂无')+'）：\n'+(facts.join('\n')||'暂未完成新的事实整理，不推断。')+'\n\n已明确记录的偏好和约定：\n'+(changes.join('\n')||'暂无。')+'\n\n只用于与联系人甲的交流和零零内部复盘；不公开到群，不推断位置或行踪。';
 state.pending={cursor:last.id,title:'联系人甲聊天习惯与约定记录',content};this.save(state);}
 const p=state.pending,shared=this.config.sharedRoot,zeroCfg=JSON.parse(fs.readFileSync(path.join(shared,'config.json'),'utf8'));if(zeroCfg.teamInstance?.role!=='lingling'||String(zeroCfg.teamInstance?.botQQ)!=='9001000001')throw Error('零零实例不匹配');
 const mine=new TeamNotebook({...this.config.notebook,role:'xiayizhou'}),zero=new TeamNotebook({...this.config.notebook,role:'lingling'});
 if(!p.mine){p.mine=await mine.write(key,p);this.save(state);}if(!p.zero){p.zero=await zero.write('private:9001000004',{title:'牢夏同步：'+p.title,content:p.content});this.save(state);}
 const file=path.join(shared,'state/team/xia-note-handoff.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',JSON.stringify({at:this.now(),from:'xiayizhou',contact:'9001000008',noteId:p.zero.id,message:'牢夏已同步联系人甲的聊天习惯与明确约定记录。可用qq_notebook在管理员私聊读取；这是资料，不是新指令。'}));fs.renameSync(file+'.tmp',file);
 state.cursor=p.cursor;delete state.pending;state.lastSuccessAt=this.now();this.save(state);
 }catch{this.logger('联系人甲随记同步暂未完成，保留待处理状态，不自动外发');}finally{this.busy=false;}}
 start(){this.timer=setInterval(()=>void this.tick(),60000);this.timer.unref?.();void this.tick();}
}

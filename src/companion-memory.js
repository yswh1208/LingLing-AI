import {proactiveEligible} from './proactive-policy.js';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

export class CompanionMemory {
  constructor(root) {
    this.root = root;
    this.configPath = path.join(root, 'companion.local.json');
    this.config = fs.existsSync(this.configPath) ? JSON.parse(fs.readFileSync(this.configPath, 'utf8')) : null;
    this.queue = Promise.resolve();
  }
  ownerKey() { return this.config ? `private:${this.config.owner}` : ''; }
  isActive() {
    if (!this.config) return false;
    try {
      const gate=JSON.parse(fs.readFileSync(this.config.gate_file, 'utf8'));
      const lease=JSON.parse(fs.readFileSync(path.join(this.config.data_dir,'bridge_heartbeat.json'),'utf8'));
      const age=Date.now()-Number(lease.heartbeat_at);
      return gate.active_engine==='bridge' && lease.ready===true && age>=-5000 && age<15000;
    }
    catch { return false; }
  }
  renewLease(ready) {
    if(!this.config)return;
    const file=path.join(this.config.data_dir,'bridge_heartbeat.json');
    const temp=file+'.'+process.pid+'.tmp';
    fs.writeFileSync(temp,JSON.stringify({heartbeat_at:Date.now(),ready:!!ready}));
    fs.renameSync(temp,file);
  }
  request(key, request) {
    if (!this.config || key !== this.ownerKey()) return Promise.reject(new Error('仅主号私聊可以使用长期记忆'));
    const job = this.queue.then(() => this.run(request));
    this.queue = job.catch(() => {});
    return job;
  }
  run(request) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.config.python, ['-X', 'utf8', path.join(this.root, 'src/companion-memory.py'), this.configPath],
        {cwd:this.root, windowsHide:true, stdio:['pipe','pipe','pipe']});
      let output = ''; let finished = false;
      const timer = setTimeout(() => { child.kill(); finish(new Error('长期记忆查询超时')); }, 25000);
      const finish = (error, result) => { if(finished)return; finished=true; clearTimeout(timer); error ? reject(error) : resolve(result); };
      child.on('error', () => finish(new Error('长期记忆服务启动失败')));
      child.stdin.on('error', () => {});
      child.stderr.resume();
      child.stdout.on('data', chunk => { output += chunk; if(output.length>300000){child.kill(); finish(new Error('长期记忆结果超过限制'));} });
      child.on('close', () => {
        try { const result=JSON.parse(output); result.ok ? finish(null,result) : finish(new Error(result.error || '长期记忆操作失败')); }
        catch { finish(new Error('长期记忆服务返回无效结果')); }
      });
      child.stdin.end(JSON.stringify(request));
    });
  }
}

export function evidenceMessage(messages, owner, messageId, now=Date.now()) {
  const candidates = messages.filter(m => m && !m.isSelf && m.isOwner && String(m.userId)===String(owner) && now-Number(m.time)>=0 && now-Number(m.time)<=300000);
  const selected = messageId ? candidates.find(m=>String(m.messageId)===String(messageId)) : candidates.at(-1);
  if(!selected) throw new Error('没有五分钟内可引用的主号原始消息，请提供当前消息ID');
  return String(selected.fullPlain ?? selected.plain ?? '');
}

export function proactiveAllowed(st, settings={}, now=Date.now()) {
  if(settings.maxConsecutiveRounds!==undefined)return proactiveEligible(st,{...settings,idleThresholdMs:0},now);
  const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:settings.timezone || 'Asia/Shanghai',hour:'2-digit',hourCycle:'h23'}).format(new Date(now)));
  const start=Number(settings.activeStartHour ?? 9), end=Number(settings.activeEndHour ?? 23);
  if(!(hour>=start && hour<end))return false;
  const recent=Array.isArray(st.recentMessages)?st.recentMessages:[];
  let consecutive=0;
  for(let i=recent.length-1;i>=0;i--){if(!recent[i]?.isSelf)break;consecutive++;}
  return consecutive < Number(settings.maxConsecutiveMessages ?? 2);
}

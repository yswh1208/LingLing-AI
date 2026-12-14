import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {encode,decode,today} from '../src/mobile-link.js';
import {mobileGuide} from '../src/lingling-mobile.js';
import {apply,relay} from '../mobile/lingling-go/index.js';
import {classifyOutboundText} from '../src/outbound-content.js';
import {SENSITIVE_RE} from '../src/sensitive.js';
import {turnPlan} from '../src/lingling-turn.js';
import vm from 'node:vm';
const root=path.resolve(import.meta.dirname,'..');
const now=Date.parse('2026-12-14T00:10:00+08:00');
const msg=(plain,opts={})=>({plain,isOwner:true,isSelf:false,time:now-1000,...opts});
const guide=(...messages)=>mobileGuide(root,messages,now);
test('phone and QQ agree on transfer format and local date',()=>{
 assert.equal(today(now),'2026-12-14');
 const text=guide(msg('零零接力 讲题 闭环分母的第二步')).split('\n').at(-1);
 const r=relay({action:'read',text},now);
 assert.deepEqual(r.context,{date:'2026-12-14',topic:'讲题',note:'闭环分母的第二步'});
 const m=relay({action:'write',text:'我弄清了反馈符号',topic:'讲题'},now);
 assert.ok(m.ok&&!m.sent);
 assert.match(guide(msg(m.line)),/我弄清了反馈符号/);
 assert.match(guide(msg(m.line),msg('接着手机聊')),/我弄清了反馈符号/);
 assert.equal(guide(msg(m.line),msg('早安')),'');
 assert.ok(!decode(m.line,'QQ',now));
});
test('drop invalid, sensitive, stale, and non-owner content',()=>{
 for(const t of ['带上验证码123456','https://invalid.local','上传文件','执行命令','说说｜新内容','换行\n继续','一'.repeat(97),'我家住址是这里']){
   assert.equal(encode('手机','日常',t,now),'');
   assert.ok(!guide(msg('零零接力 计划 '+t)).includes(t));
 }
 const old=encode('手机','读书','还在读旧书',now-7*86400000);
 assert.doesNotMatch(guide(msg(old)),/还在读旧书/);
 for(const extra of [{isSelf:true},{isOwner:false}]){
  assert.equal(guide(msg('手机零零设定',extra)),'');
  assert.equal(guide(msg('零零接力',extra)),'');
 }
 assert.ok(!decode('零零接力｜手机｜2026-02-31｜日常｜书店','手机',now));
 assert.ok(!decode(encode('手机','日常','晴天',now+86400000),'手机',now));
});
test('mobile role fits one bubble and contains no internal commands or account IDs',()=>{
 const role=fs.readFileSync(path.join(root,'mobile/lingling-go/role.txt'),'utf8').trim();
 assert.ok(guide(msg('手机零零设定')).endsWith(role));
 assert.ok(role.length<800&&!SENSITIVE_RE.test(role)&&!classifyOutboundText(role).blocked);
 assert.doesNotMatch(role,/\d{7,}|qq_send|mcp__|C:\\|[a-z]+:\/\//i);
});
test('optional package registers only one text tool and preserves package parity',async()=>{
 assert.equal(fs.readFileSync(path.join(root,'mobile/lingling-go/mobile-link.js'),'utf8'),fs.readFileSync(path.join(root,'src/mobile-link.js'),'utf8'));
 const tools=[];apply({effect:f=>f(),tools:{register:t=>tools.push(t)}});
 assert.deepEqual(tools.map(t=>t.name),['lingling_link']);
 const result=await tools[0].execute({action:'write',text:'先画框图',topic:'讲题'});
 assert.equal(result.sent,false);
 assert.ok(decode(result.line,'手机'));
 assert.equal(tools[0].output.render({},result)[0].type,'text');
});
test('actual owner prompt adapter works while waiting and suppresses unrelated turn hints',()=>{
 const code=fs.readFileSync(path.join(root,'src/bridge.js'),'utf8');
 const snippet=code.slice(code.indexOf('  let turnCache='),code.indexOf('  const activeWaits ='));
 const context=vm.createContext({ROOT:root,turnPlan,mobileGuide});
 vm.runInContext(snippet,context);
 const m=msg('零零接力 讲题 第二步还没看懂',{time:Date.now()});
 const guide=context.planForOwner({recentMessages:[m]}).guide;
 assert.match(guide,/零零接力｜QQ｜/);
 assert.doesNotMatch(guide,/【本轮讲题】/);
});

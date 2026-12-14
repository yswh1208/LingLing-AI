import test from 'node:test';
import assert from 'node:assert/strict';
import {turnPlan,groupBubbles} from '../src/lingling-turn.js';
import {visualEvidence} from '../src/leisure/learn/understand.js';
import {CompanionMemory} from '../src/companion-memory.js';
import fs from 'node:fs';
import vm from 'node:vm';
const now=Date.parse('2026-12-14T16:00:00+08:00'),night=now+8*3600000;
const msg=(plain,extra={})=>({plain,time:now-300,...extra});
test('ordinary conversation coalesces without loss or changing nighttime or explicit requests',()=>{
 const xs=['我在呀','怎么啦','刚看到','还有一件事'];
 assert.deepEqual(groupBubbles(xs,[msg('嗯')],900,now),[xs.join('\n')]);
 assert.deepEqual(groupBubbles(xs,[msg('嗯')],900,night),xs);
 assert.deepEqual(groupBubbles(xs,[msg('分开发给我')],900,now),xs);
 assert.equal(groupBubbles(xs,[msg('好')],7,now).join('\n'),xs.join('\n'));
});
test('photo and follow-up focus on the step, preserve teaching options, stop on topic change',()=>{
 const photo=msg('[图片]',{hasMedia:true,messageId:'-123'});
 const p=[photo,msg('帮我讲一下这道题'),msg('第二步怎么来的，先别给答案')];
 const t=turnPlan(p,now);
 assert.match(t.guide,/qq_get_message_images.*-123/);assert.match(t.guide,/点名的那一步/);
 assert.match(t.guide,/只给下一步提示/);
 assert.match(turnPlan([msg('解方程 x^2+1=0'),msg('只要答案')],now).guide,/只发最终结果/);
 assert.match(turnPlan([msg('这道题我做的对不对')],now).guide,/第一处偏差/);
 assert.equal(!!turnPlan([...p,msg('换个话题'),msg('为什么')],now).tutor,false);
 assert.equal(!!turnPlan([msg('我今天好累')],now).tutor,false);
});
test('special cases and topic-specific coaching',()=>{
 for(const [q,re] of [['单位负反馈 G(s)=2/(s+1)求闭环',/反馈方向/],['求导:2x²',/定义域/],['电路图怎么解',/极性/],['求证这个不等式',/定理前提/]]){
  assert.match(turnPlan([msg(q)],now).guide,re);
 }
 assert.equal(turnPlan([msg('晚安',{time:night-1})],night).guide,'');
});
test('frame references require the actual sample and safe static description',()=>{
 const f=[{index:5,second:12,sha256:'a'.repeat(64),jpeg:'secret'}];
 const card={frameId:'f0',observation:'桌子左边摆着一杯茶'};
 assert.equal(visualEvidence(card,f).second,12);assert.ok(!('jpeg' in visualEvidence(card,f)));
 assert.equal(visualEvidence({...card,frameId:'f1'},f),null);
 assert.equal(visualEvidence({...card,observation:'然后我试了试'},f),null);
});
test('owner prefetch is isolated across incoming messages and does not need HTTP helpers',async()=>{
 const src=fs.readFileSync(new URL('../src/bridge.js',import.meta.url),'utf8');
 const code=src.slice(src.indexOf('  let turnCache='),src.indexOf('  const activeWaits ='));
 const pending=[];let trigger;
 const context=vm.createContext({cfg:{},turnPlan:m=>turnPlan(m,now),setTimeout:f=>{trigger=f;return 1},clearTimeout(){},
   activeWaits:new Map(),companionMemory:{ownerKey:()=>1,request:()=>new Promise(r=>pending.push(r))}});
 vm.runInContext(code,context);
 const st={recentMessages:[msg('解方程 x^2=4')]};
 context.prepareOwnerTurn(st,st.recentMessages[0]);const first=trigger();
 st.recentMessages.push(msg('解方程 x^2=9'));
 context.prepareOwnerTurn(st,st.recentMessages.at(-1));const second=trigger();
 pending[1]({verified:true,result:'new-check'});await second;
 pending[0]({verified:true,result:'old-check'});await first;
 assert.match(context.planForOwner(st).guide,/new-check/);
 assert.doesNotMatch(context.planForOwner(st).guide,/old-check/);
});

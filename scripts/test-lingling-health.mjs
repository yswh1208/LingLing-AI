import test from 'node:test';
import assert from 'node:assert/strict';
import {collectTurn,deliveryIssue,retryDue,healthSummary} from '../src/lingling-health.js';
import {createTurnCollector} from '../src/dsh-client.js';
import {pendingOwner} from '../src/lingling-health.js';
import {claimErrorNotice,needsReplyResume} from '../src/conversation-safety.js';
import fs from 'node:fs';
import vm from 'node:vm';
import {recentInterests,pickInterest,storyHistory} from '../src/leisure/interest-history.js';
const now=Date.parse('2026-12-14T10:00:00+08:00');
const fresh=()=>({lastIncomingAt:now-1000,lastUnreadSeq:4,unread:[{seq:4,isOwner:true,time:now-1000}]});
test('late metadata after a completed turn cannot strand the next private message',()=>{
  const buffers=new Map();
  const push=(type,turn=2)=>collectTurn(buffers,'sid',{type,data:{turn,message:{content:[{type:'text',text:'ok'}]}}},createTurnCollector);
  push('turn/start');push('assistant/message');
  assert.equal(push('turn/end').text,'ok');buffers.delete('sid');
  for(const type of ['request/header','session/update','assistant/chunk','turn/end'])push(type);
  assert.equal(buffers.size,0);
  push('turn/start',3);assert.equal(buffers.size,1);
});
test('preset conflict survives restart with capped backoff and no raw error',()=>{
  let t=now,st=fresh();
  for(const delay of [15000,60000,180000,0]){
    const issue=deliveryIssue(st,4,Error('agent-preset/invalid: PRIVATE'),false,t);
    assert.ok(!JSON.stringify([st,issue]).includes('PRIVATE'));
    assert.match(healthSummary(st,true,false,t),/配置异常/);
    assert.equal(retryDue(st,t),false);
    t+=delay;
    st=JSON.parse(JSON.stringify(st));
    assert.equal(retryDue(st,t),!!delay);
  }
});
test('explicit rejection can retry, uncertain submission or canceled/read/answered messages cannot',()=>{
  const st=fresh();
  deliveryIssue(st,4,Error('timeout'),false,now);
  assert.equal(retryDue(st,now+60000),false);
  for(const patch of [{lastUnreadSeq:5},{lastAiReplyAt:now},{unread:[]},{unread:[{seq:4,time:now-100,isOwner:false}]}]){
    const s=fresh();deliveryIssue(s,4,'rejected',true,now);
    assert.ok(retryDue(s,now+20000));
    assert.ok(!retryDue({...s,...patch},now+20000));
    assert.ok(!retryDue(s,now+1800001));
  }
});
test('recent interests need verified engagement on different days and respect the pool',()=>{
  const card=(day,key)=>({at:new Date(now-day*86400000).toISOString(),bvid:key+day,status:'saved',
    card:{adopt:true},keyword:key,evidence:{content:{complete:true}}});
  const rows=[card(1,'电影'),card(2,'电影'),card(1,'音乐'),card(32,'音乐'),card(1,'做饭'),{...card(2,'做饭'),evidence:{}}];
  assert.deepEqual(recentInterests(rows,now),['电影']);
  assert.equal(pickInterest(['音乐','电影'],['电影'],()=>0),'电影');
  assert.equal(pickInterest(['音乐'],['电影'],()=>0),'音乐');
});
test('completed story remains visible behind many later readings; no future or planned events',()=>{
  const item=(d,status='done')=>({at:new Date(now-d*86400000).toISOString(),status,sourceKind:'roleplay_fiction'});
  const old=item(15);
  const result=storyHistory([item(1,'planned'),old,item(-1),...Array.from({length:12},(_,i)=>({...item(i),sourceKind:'tool_activity',reading:{}}))],now);
  assert.equal(result.length,3);assert.equal(result.at(-1),old);
});

test('bridge failure, one safe notice, recovery and cancellation while loading memory',async()=>{
  const code=fs.readFileSync(new URL('../src/bridge.js',import.meta.url),'utf8');
  const body=code.slice(code.indexOf('  function recordOwnerFailure('),code.indexOf('  function cancelReplyCheckV2('));
  let time=Date.now(),attempts=0;
  const st={...fresh(),wakeConfig:{},wakeTimes:[],recentMessages:[],lastIncomingAt:time-100};
  st.unread[0].time=time-100;
  const notices=[],key='private:100',noop=()=>{};
  const env=vm.createContext({cfg:{},currentMode:'reserved2',socialV2:{paused:false},isCurrentPersonaKey:()=>true,
    isManagedPersonaKey:()=>false,isSessionAllowedInCurrentMode:()=>true,isConversationBusyV2:()=>false,
    isFriendAudience:()=>false,linglingOwner:k=>k===key,getSocialV2State:()=>st,deliveryIssue,pendingOwner,
    claimErrorNotice,needsReplyResume,stopSendingActive:()=>false,saveSocialV2State:noop,log:noop,
    cancelReplyCheckV2:noop,buildWakePromptV2:()=>'',preparingWake:new Set(),pendingWakeKeys:new Set(),
    companionMemory:{ownerKey:()=>key,request:async()=>({context:''})},currentRoleHintV2:()=>'',archiveContext:()=>'',
    armPendingWakeLease:noop,disarmPendingWakeLease:noop,sendToQQ:async(k,msg)=>notices.push([k,msg]),
    deliverPrompt:async()=>{attempts++;if(attempts<3)throw Error('agent-preset/invalid: secret');return {ok:true};}});
  vm.runInContext(body,env);
  await env.sendWakePromptV2(key,'private');
  assert.ok(retryDue(st,time+20000));assert.equal(notices.length,1);
  assert.equal(notices[0][0],key);assert.ok(!notices[0][1].includes('secret'));
  await env.sendWakePromptV2(key,'deliveryRetry');
  assert.equal(notices.length,1);assert.equal(st.deliveryIssue.failures,2);
  await env.sendWakePromptV2(key,'deliveryRetry');
  assert.equal(st.deliveryIssue,null);assert.equal(retryDue(st,time+240000),false);
  deliveryIssue(st,4,'preset already registered');
  env.companionMemory.request=async()=>{st.lastAiReplyAt=Date.now();return {context:''}};
  await env.sendWakePromptV2(key,'deliveryRetry');
  assert.equal(attempts,3);assert.equal(env.preparingWake.size,0);
});

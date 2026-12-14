import test from 'node:test';
import assert from 'node:assert/strict';
import {createReplyRecovery} from '../src/reply-recovery.js';
function harness(){let tasks=[];const sent=[];let current=true;const r=createReplyRecovery({setTimer:fn=>{const t={fn};tasks.push(t);return t;},clearTimer:t=>{t.canceled=true;}});return {r,sent,setCurrent:v=>current=v,start:id=>r.startWork(id,()=>current,()=>sent.push(id)),fire:async n=>{tasks[n].fn();await Promise.resolve();await Promise.resolve();},tasks};}
const message={key:'private:123',sessionId:'s1',ownerQQ:123,lastIncomingAt:10000,lastAiReplyAt:9000,lastUnreadSeq:5,now:12000};
test('delivery repair only once per incoming message, next message can recover',()=>{const r=createReplyRecovery();assert.equal(r.claimDeliveryRepair(message),true);assert.equal(r.claimDeliveryRepair(message),false);assert.equal(r.claimDeliveryRepair({...message,lastUnreadSeq:6}),true);});
test('repair opens to any valid private chat; group/invalid key/missing session or sequence rejected',()=>{
  const r=createReplyRecovery();
  assert.equal(r.claimDeliveryRepair({...message,key:'private:456',ownerQQ:999}),true);      // 非管理员私聊允许（2026-10-30 修复）
  assert.equal(r.claimDeliveryRepair({...message,key:'group:123'}),false);                   // 群聊不允许
  assert.equal(r.claimDeliveryRepair({...message,key:'private:abc'}),false);                 // 非法 key
  assert.equal(r.claimDeliveryRepair({...message,sessionId:''}),false);                      // 无会话
  assert.equal(r.claimDeliveryRepair({...message,lastUnreadSeq:0}),false);
  assert.equal(r.claimDeliveryRepair({...message,lastUnreadSeq:NaN}),false);
});
test('no recovery for answered, stale or future messages',()=>{for(const change of [{lastAiReplyAt:10000},{lastAiReplyAt:11000},{now:610001},{lastIncomingAt:13000}])assert.equal(createReplyRecovery().claimDeliveryRepair({...message,...change}),false);});
test('completed work clears progress reminder',async()=>{const h=harness();h.start('s');h.r.finishWork('s');await h.fire(0);assert.deepEqual(h.sent,[]);});
test('long work gets only one reminder',async()=>{const h=harness();h.start('s');await h.fire(0);await h.fire(0);assert.deepEqual(h.sent,['s']);});
test('mode change, revoked session, prior send or pending approval suppresses reminder',async()=>{const h=harness();h.start('s');h.setCurrent(false);await h.fire(0);assert.deepEqual(h.sent,[]);});
test('new turn replaces old timer; stale timer cannot send',async()=>{const h=harness();h.start('s');h.start('s');await h.fire(0);assert.deepEqual(h.sent,[]);await h.fire(1);assert.deepEqual(h.sent,['s']);});

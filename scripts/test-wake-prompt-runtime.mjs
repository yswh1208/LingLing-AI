import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {resolveSessionPersona} from '../src/persona-routes.js';
const source=fs.readFileSync(new URL('../src/bridge.js',import.meta.url),'utf8');
const start=source.indexOf('  function buildWakePromptV2(key, reason) {');
const end=source.indexOf('\n  function buildWakeReminderPromptV2(',start);
assert(start>=0&&end>start);
const fn=source.slice(start,end).trim();
function load(role,text=fn){
 const calls=[],empty=()=>'';
 const context={styleReviewWorker:{pendingContext:()=>''},buildCommentContext:()=>'',fixedInstance:{role},cfg:{ownerQQ:9001000004,socialV2:{sticker:{enabled:false}}},PROJECT_ROOT:'test-only',resolveSessionPersona,
  roleSchedule:{applyLifeCommand:(root,r,key)=>calls.push({op:'command',role:r,key}),sessionContext:(root,r,key)=>{calls.push({op:'context',role:r,key});return 'FICTIONAL-SCHEDULE-'+r;}},
  personaExperience:{lifeContext:empty,context:empty},isFriendAudience:()=>true,recentLifeContext:empty,expressionContext:()=>role==='xiayizhou'?'':'LEARNING-'+role,conversationRoleState:()=>({role}),getSocialV2State:()=>({agentToken:'fixture-only',recentMessages:[],unread:[]}),
  formatMemoryV2:empty,contactStyleBlock:empty,personaAddendumBlock:empty,diaryContextBlock:empty,estimateTokens:()=>0,formatParticipationV2:empty,
  audienceFor:()=>({role}),looksLikeUnfinished:()=>false,teamControl:{context:empty},legacyXiaContext:empty,zeroManagementContext:()=>false,fishNetwork:{ownerContext:empty},missedRequests:{context:empty},friendStickerHint:'',Date};
 return {build:vm.runInNewContext('('+text+')',context),calls};
}
for(const role of ['lingling','feiyu','xiayizhou']) test(role+' executes actual wake builder across all wake reasons without HTTP-local variables',()=>{
 const {build,calls}=load(role);
 for(const key of ['private:9001000004','private:9001000008','group:9001000005'])for(const reason of ['bootstrap','timeout','replyCheck','proactiveCheck','backlogCheck','ownerTask','poke','message']){
  const prompt=build(key,reason);assert.match(prompt,new RegExp('FICTIONAL-SCHEDULE-'+role));assert.match(prompt,/qq_send_message/);
  if(role!=='xiayizhou')assert.equal(prompt.split('LEARNING-'+role).length-1,1,'relevant learning is present once for every wake reason');
  else assert.doesNotMatch(prompt,/LEARNING-/);
 }
 assert(calls.every(c=>c.role===role));assert.equal(calls.length,48);
});
test('regression test catches previous sessionPersona scope error',()=>{
 const old=fn.replace('roleSchedule.applyLifeCommand(PROJECT_ROOT,schedulePersona,','roleSchedule.applyLifeCommand(PROJECT_ROOT,sessionPersona(key),');
 assert.notEqual(old,fn);
 assert.throws(()=>load('lingling',old).build('private:9001000004','message'),/sessionPersona is not defined/);
});
test('reply attribution matches only the current role and Xia stays out of external learning',()=>{
 const block=source.slice(source.indexOf('  function longestCommonSubstring('),source.indexOf('  function recentLifeContext('));
 for(const role of ['lingling','feiyu','xiayizhou']){
  const logged=[];
  const record=vm.runInNewContext(block+'\nrecordReplyUsage',{
   fixedInstance:{role},cfg:{ownerQQ:9001000004},resolveSessionPersona,
   getSocialV2State:()=>({lastLearningCardIds:['test-card']}),
   listLearnCards:()=>[{id:'test-card',variants:{lingling:{text:'零零自己的测试表达'},feiyu:{text:'大肥鱼独有接话示例'}}}],
   logLearnUsage:x=>logged.push(x),log:()=>{}
  });
  const other=role==='lingling'?'大肥鱼独有接话示例':'零零自己的测试表达';
  record('private:9001000004',[other]);
  if(role==='xiayizhou'){assert.equal(logged.length,0);continue;}
  assert.equal(logged[0].cardIds.length,0);
  record('private:9001000004',[role==='lingling'?'零零自己的测试表达':'大肥鱼独有接话示例']);
  assert.deepEqual([...logged[1].cardIds],['test-card']);
 }
});

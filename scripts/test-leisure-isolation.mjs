import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {resolveLeisureRole} from '../src/leisure/role-tools.js';
import {buildCommentContext} from '../src/leisure/comment-context.js';
import {understand} from '../src/leisure/learn/understand.js';
test('identical contact key routes by verified token, never defaults to zero',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'leisure-roles-'));
 try{
  for(const [i,role] of ['lingling','feiyu','xiayizhou'].entries()){
   const d=role==='lingling'?root:path.join(root,'runtime',role);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'config.json'),JSON.stringify({teamInstance:{role},consolePort:3100+i}));
  }
  const probe=async(port,headers)=>port===3101&&headers['x-agent-token']==='fish-only'?{ok:true,key:'private:123',role:'feiyu',account:{ok:true}}:null;
  assert.equal((await resolveLeisureRole(root,{key:'private:123',token:'fish-only'},probe)).role,'feiyu');
  await assert.rejects(resolveLeisureRole(root,{key:'private:456',token:'fish-only'},probe));
  await assert.rejects(resolveLeisureRole(root,{key:'private:123'},probe));
  await assert.rejects(resolveLeisureRole(root,{key:'private:123',token:'zero-token'},probe));
 }finally{fs.rmSync(root,{recursive:true,force:true})}
});
test('comment context uses only supplied verified own records and real dates',()=>{
 const cards=[{status:'saved',date:'2026-11-02',bvid:'BV9001000009',title:'own-video',steps:{read_comments:'done',understand:'done',saved:'done'},evidence:{comments:[{id:'1',text:'own comment'}]}}];
 assert.match(buildCommentContext('评论区说什么','feiyu',cards),/own comment/);
 assert.match(buildCommentContext('评论区说什么','feiyu',cards),/2026-11-02/);
 assert.equal(buildCommentContext('晚安','feiyu',cards),'');
 assert.equal(buildCommentContext('评论区说什么','xiayizhou',cards),'');
 cards[0].steps.understand='failed';assert.doesNotMatch(buildCommentContext('评论区说什么','feiyu',cards),/own comment/);
});
test('short comment aliases map exactly back to real long source IDs',async()=>{
 const original=globalThis.fetch;const read=fs.readFileSync;fs.readFileSync=(file,...args)=>String(file).endsWith('settings.json')?JSON.stringify({apiKey:'fixture-only'}):read(file,...args);
 const id='11999999999999999999';const row={id,parentId:'0',rootId:'0',text:'A verified public comment',isReply:false};
 globalThis.fetch=async(url,init)=>{
  const body=JSON.parse(init.body);assert.match(body.messages[1].content,/id=r0 parent=none/);
  return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({threadUsed:false,sourceId:'r0',intent:'接话测试',technique:'顺着回应',fits:'日常交流',avoid:'认真求助',feiyu:'本角色自己的示例',advances:true,adopt:true})}}]})};
 };
 try{const c=await understand({role:'feiyu',title:'test',subtitle:'public fixture',pack:{flat:[row],byId:new Map([[id,row]])}});assert.equal(c.sourceId,id)}finally{globalThis.fetch=original;fs.readFileSync=read}
});

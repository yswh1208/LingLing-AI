// No live profiles, posts, files or provider requests. Own a fresh workspace for each test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {rotateCandidates} from '../src/leisure/learn/pipeline.js';
import {subtitleSegments,groundedNote,readingPassages,readingEvidence} from '../src/leisure/learn/understand.js';
import {sliceCues} from '../src/leisure/video.js';
import {autoSlot,publicCaption,eligiblePost,similarPost} from '../src/qzone/post-policy.js';
const root=path.resolve(import.meta.dirname,'..');
const t=Date.parse('2026-12-14T17:00:00+08:00');
const novel={status:'done',at:new Date(t).toISOString(),readCommitted:true,
 reading:{title:'测试书',text:'院子里有一只白猫，它又睡着了。'},
 result:{wantsShare:true,sourceQuote:'院子里有一只白猫',shareAnchor:'白猫',summaryPublic:'我倒是有点羡慕这只白猫，在哪都睡得着。'}};

function fixture(ctx){
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'lingling-leisure-'));
 ctx.after(()=>{if(path.dirname(tmp)===os.tmpdir() && path.basename(tmp).startsWith('lingling-leisure-'))fs.rmSync(tmp,{recursive:true,force:true});});
 for(const item of ['leisure','qzone','events','assets','file-lock.js']){
   fs.cpSync(path.join(root,'src',item),path.join(tmp,'src',item),{recursive:true,filter:f=>!f.includes('__pycache__')});
 }
 function save(rel,value){const file=path.join(tmp,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value));}
 save('package.json',{type:'module'});
 return {tmp,save,load:rel=>import(pathToFileURL(path.join(tmp,'src',rel)).href)};
}

test('legacy bookmark migrates; switching books keeps offsets and never reopens a finished book',async ctx=>{
 const {tmp,save,load}=fixture(ctx);
 const books=await load('leisure/books.js');
 const add=(name,text)=>{const f=path.join(tmp,name+'.txt');fs.writeFileSync(f,text);return books.importBook(f)};
 const a=add('甲','甲'.repeat(180)+'。'+'乙'.repeat(90)),b=add('乙','丙'.repeat(550));
 save('state/leisure/progress.json',{bookId:a.id,chapter:0,charOffset:5});
 const part=books.readNext(200);
 assert.equal(part.from.charOffset,5);assert.ok(part.text.endsWith('。'));
 books.commitRead(a.id,part.to);
 books.setProgress(b.id,0,50);
 assert.deepEqual(books.readNext(200,a.id).from,part.to);
 books.commitRead(b.id,books.readNext(600).to);
 const last=books.readAvailable(300);
 assert.equal(last.bookId,a.id);assert.equal(last.text,'乙'.repeat(90));
 books.commitRead(a.id,last.to);
 assert.ok(books.listBooks().every(x=>x.progress.finished));
 assert.equal(books.readAvailable(300).finished,true);
 assert.equal(books.readAvailable(300).ok,false);
});
test('manual bookmark change during reflection is preserved; no stale event',async ctx=>{
 const {tmp,load}=fixture(ctx);
 const books=await load('leisure/books.js'), {createDailyLifeWorker}=await load('leisure/daily-life.js');
 const f=path.join(tmp,'书.txt');fs.writeFileSync(f,'一页。'.repeat(2200));const b=books.importBook(f);
 const worker=createDailyLifeWorker({deps:{reflect:async()=>{books.setProgress(b.id,0,58);return {...novel.result}}}});
 await worker.step();
 assert.equal(books.readNext(200).from.charOffset,58);
 assert.equal((await load('events/store.js')).recentEvents(5).length,0);
});
test('reading citations preserve the original even when a quote has changed punctuation',()=>{
 const text='甲'.repeat(75)+'📖她把红色的书签夹在第三页。明天再读。';
 const p=readingPassages(text);
 assert.equal(p.join(''),text);
 assert.ok(p[1].startsWith('📖'));
 assert.equal(readingEvidence(text,p,{sourceId:'[p1]',sourceQuote:'她把红色的书签夹在第三页！'}),p[1]);
 assert.equal(readingEvidence(text,p,{sourceId:'p1',sourceQuote:'她把红色的书签夹在第三页。'}),'她把红色的书签夹在第三页。');
 assert.equal(readingEvidence(text,p,{sourceId:'p80',sourceQuote:'她把书签扔了。'}),'');
 assert.equal(readingEvidence(text,p,{sourceQuote:'       甲  '}),'');
});
test('video queue alternates topics, drops duplicate IDs, and refreshes a single-topic queue',()=>{
 const v={bvid:'a',keyword:'猫'},history=[v,v];
 assert.equal(rotateCandidates([v,v,{bvid:'b',keyword:'手作'}],history).sorted.map(x=>x.bvid).join(''),'ba');
 assert.ok(rotateCandidates([v],history).refresh);
 assert.equal(sliceCues([{text:'一句',from:0,to:1}],0,100).nextIndex,1);
});
test('subtitle references use real text, not comments or a made-up personal experience',()=>{
 const segments=subtitleSegments('今天试做纸书签。\n把两边对齐，再折进去。');
 const note={subtitleId:'s0',videoSummary:'纸书签折法',reaction:'我试了三次才成功'};
 assert.equal(groundedNote(segments,note).quote,segments[0]);
 assert.equal(groundedNote(segments,note).reaction,'');
 assert.equal(groundedNote(segments,{...note,subtitleId:'r0'}),null);
 assert.equal(groundedNote(segments,{...note,subtitleId:'s999'}),null);
});
test('Qzone: night, uncertainty, same-day posts, boilerplate, spoilers and private data are blocked',()=>{
 assert.equal(autoSlot([],Date.parse('2026-12-14T00:00:05+08:00')),false);
 for(const publishStatus of ['published','publishing','unknown']){
   assert.equal(autoSlot([{publishStatus,triedAt:new Date(t-7*3600000).toISOString()}],t),false);
 }
 assert.ok(publicCaption(novel).includes('《测试书》'));
 for(const text of ['我终于读完了全书','我知道凶手是谁了','彰显出世间大义，令我受益匪浅','我刚刚收到验证码','我看到了私聊消息','我读了三遍']){
   assert.equal(publicCaption({...novel,result:{...novel.result,summaryPublic:'白猫，'+text}}),'');
 }
 assert.equal(publicCaption({...novel,result:{...novel.result,summaryPublic:'我一直在想袖口的毛边',shareAnchor:'毛边'}}),'');
 assert.equal(publicCaption({...novel,result:{...novel.result,summaryPublic:'白猫让我停住——它不是懒，是从容。'}}),'');
 assert.equal(publicCaption({...novel,readCommitted:false}),'');
 assert.ok(similarPost('今天店里的小猫又趴在柜台上了。','今天店里的小猫又趴在柜台上啦！'));
 assert.equal(eligiblePost([['book',novel]],[],t-2*3600000),null);
 const other={status:'done',at:new Date(t).toISOString(),result:{wantsShare:true,summaryPublic:'刚把书签剪圆，摸着舒服多了。'}};
 assert.equal(eligiblePost([['book',novel],['life',other]],[],t)[0],'life');
 assert.equal(eligiblePost([['life',{...other,status:'planned'}]],[],t),null);
});
test('uncertain result is verified from own feed without sending twice',async ctx=>{
 const {load,save}=fixture(ctx);
 const api=await load('qzone/publish.js');
 save('state/qzone/astrbot.json',{baseUrl:'https://invalid.local',username:'fixture'});
 save('state/qzone/astrbot-token.json',{token:'test',at:Date.now()});
 const draft={draftId:'draft',status:'draft',text:'新剪的一叠纸样。',publishStatus:'not_published'};
 save('state/qzone/drafts.jsonl',draft);
 let posts=0,visible=false;
 ctx.mock.method(globalThis,'fetch',async url=>{
   if(url.endsWith('/publish')){posts++;throw Error('network lost');}
   assert.match(url,/feed\?scope=self/);
   return {ok:true,json:async()=>({data:{items:visible?[{can_delete:true,content:draft.text,created_at:Date.now()/1000,tid:'verified'}]:[]}})};
 });
 await assert.rejects(api.publishDraft('draft',{dryRun:false}),/待核实/);
 assert.ok((await api.verifyDraft('draft')).uncertain);
 visible=true;
 assert.equal((await api.verifyDraft('draft')).tid,'verified');
 assert.equal(api.readDrafts()[0].publishStatus,'published');
 assert.equal(posts,1);
});

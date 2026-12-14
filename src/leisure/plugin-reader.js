import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {LEISURE_DIR,readJson,writeJsonAtomic} from './paths.js';
import {politeDelay,markRisk,reservePluginRead,recordCacheHit} from './bili-budget.js';
import {withFileLock} from '../file-lock.js';
export function pluginReaderEnabled(){return readJson(path.join(LEISURE_DIR,'plugin-reader.json'),{}).enabled===true;}
const ALLOWED=new Set(['bili_search','bili_subtitle','bili_comments']);
export async function pluginPreview(bvid){
 const cfg=readJson(path.join(LEISURE_DIR,'plugin-reader.json'),{});
 if(!cfg.enabled||!/^BV[0-9a-zA-Z]{10}$/.test(bvid)||cfg.preview===false)return [];
 try{
  await reservePluginRead(2,'bili_preview');
  const {stdout}=await promisify(execFile)(cfg.python,['-X','utf8',path.join(import.meta.dirname,'preview.py'),bvid],
    {windowsHide:true,timeout:16500,maxBuffer:900000});
  const result=JSON.parse(stdout);
  if(result.cooldown)markRisk(30,'bili_preview');
  return Array.isArray(result)?result.slice(0,3):[];
 }catch{return [];}
}
export async function pluginRead(tool,args,opts={}){
 if(!ALLOWED.has(tool))throw Error('只允许插件只读采集工具');
 const cfg=readJson(path.join(LEISURE_DIR,'plugin-reader.json'),{});
 if(!cfg.enabled||!fs.existsSync(cfg.python)||!fs.existsSync(path.join(cfg.home,'mcp_server.py')))throw Error('原刷B站插件未就绪');
 const hash=crypto.createHash('sha256').update(JSON.stringify({tool,args})).digest('hex');
 const file=path.join(LEISURE_DIR,'plugin-cache',hash+'.json');
 return withFileLock(file+'.lock',async()=>{
  const cached=readJson(file,null);
  // fresh=true：跳过读取但仍刷新缓存。搜索结果会随“都学过了”而过期，不能一直吃 24 小时前的旧结果。
  if(!opts.fresh&&cached&&Date.now()-cached.at<24*3600000){recordCacheHit(tool);return cached.value;}
  // Subtitle includes metadata/signing/download; comment previews fit one API page plus metadata.
  await reservePluginRead(tool === 'bili_comments' ? 2 : 4, tool);
  const value=await new Promise((resolve,reject)=>{
   const child=spawn(cfg.python,['-X','utf8',path.join(import.meta.dirname,'plugin-reader.py'),cfg.home],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,HOME:process.env.HOME||process.env.USERPROFILE||'C:\\Users\\USER',USERPROFILE:process.env.USERPROFILE||'C:\\Users\\USER',HOMEDRIVE:process.env.HOMEDRIVE||'C:',HOMEPATH:process.env.HOMEPATH||'\\Users\\USER',BILI_MCP_TOOLS:[...ALLOWED].join(','),PYTHONUTF8:'1'}});
   let chunks=[],bytes=0,done=false;const timer=setTimeout(()=>{child.kill();finish(Error('插件读取超时'));},110000);
   function finish(e,v){if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(v);}
   child.on('error',()=>finish(Error('无法启动插件读取器')));child.stdin.on('error',()=>{});child.stderr.on('data',()=>{});
   child.stdout.on('data',c=>{bytes+=c.length;if(bytes>8*1024*1024){child.kill();finish(Error('插件返回超出读取预算'));}else chunks.push(c);});
   child.on('close',code=>{try{const j=JSON.parse(Buffer.concat(chunks).toString('utf8').trim());if(j.error||code!==0){if(/-412|-352|-401/.test(String(j.error)))markRisk(30,'dsh-bili-scroll');throw Error(String(j.error||'插件读取失败').replace(/https?:\/\/\S+/g,'[url]'));}finish(null,j);}catch(e){finish(e);}});
   child.stdin.end(JSON.stringify({tool,args}));
  });writeJsonAtomic(file,{at:Date.now(),tool,value});return value;
 },{timeoutMs:120000});
}
export async function pluginDiscover(keyword,limit=8,opts={}){return pluginRead('bili_search',{keyword,num:limit},opts);}
export async function pluginVideo(url){
 const bvid=String(url).match(/BV[0-9A-Za-z]{10}/)?.[0];if(!bvid)throw Error('需要BV号');
 const j=await pluginRead('bili_subtitle',{bvid});if(!j.text)throw Error(j.message||'该视频没有可用字幕');
 return {platform:'bilibili',bvid,title:j.title,owner:'',subtitleSource:'dsh-bili-scroll:'+j.language,cues:j.text.split('\n').filter(Boolean).map(text=>({text})),source:'dsh-bili-scroll'};
}
export function normalizePluginComments(bvid,hot,latest){
 const flat=[],seen=new Set();
 for(const c of [...((hot&&hot.comments)||[]),...((latest&&latest.comments)||[])]){
  const id=String(c.rpid||'');if(!id||id==='0')continue;
  if(!seen.has(id)){flat.push({id,parentId:'0',rootId:'0',text:String(c.content||''),like:c.like||0,isReply:false});seen.add(id);}
  for(const r of c.top_replies||[]){const rid=String(r.rpid||'');if(!rid||rid==='0'||seen.has(rid))continue;flat.push({id:rid,parentId:String(r.parent||'0'),rootId:String(r.root||'0'),text:String(r.content||''),like:r.like||0,isReply:true});seen.add(rid);}
 }
 const threads=flat.filter(c=>!c.isReply).map(root=>({root,replies:flat.filter(r=>r.isReply&&r.rootId===root.id)})).filter(t=>t.replies.length);
 return {meta:{bvid,title:(hot&&hot.title)||(latest&&latest.title)||'',aid:(hot&&hot.aid)||(latest&&latest.aid)||0,owner:(hot&&hot.owner)||(latest&&latest.owner)||'',desc:''},flat,byId:new Map(flat.map(c=>[c.id,c])),threads,totalComments:flat.length,threadCount:threads.length,replyCount:flat.filter(c=>c.isReply).length,source:'dsh-bili-scroll'};
}
// 插件签名是 bili_comments(bvid, num)，没有 order 参数；一次取 20 条（插件默认按热度排序）
export async function pluginComments(bvid){const pack=await pluginRead('bili_comments',{bvid,num:20});return normalizePluginComments(bvid,pack,null);}

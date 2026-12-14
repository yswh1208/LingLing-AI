import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {randomUUID,createHash} from 'node:crypto';

const DIR=path.dirname(fileURLToPath(import.meta.url));
const ROOT=path.resolve(DIR,'../..');
export const QUEUE=path.join(ROOT,'state/simulink');
export const IMAGES=path.join(ROOT,'state/assets/imported/simulink');
const BLOCKS=JSON.parse(fs.readFileSync(path.join(DIR,'blocks.json'),'utf8'));
const sources=new Map(BLOCKS.map(b=>[b.source,b]));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}};
function alive(pid){try{process.kill(Number(pid),0);return true;}catch{return false;}}
function matlabExe(){const c=read(path.join(ROOT,'config.json'));return c?.simulink?.matlabExe||'D:\\MATLAB\\R2025b\\bin\\matlab.exe';}
function ensureDirs(){for(const d of [QUEUE,IMAGES])fs.mkdirSync(d,{recursive:true});}
function freshReady(){const r=read(path.join(QUEUE,'ready.json'));return r&&Date.now()/1000-r.at<180&&alive(r.pid)?r:null;}
export function status(){const r=freshReady(),c=read(path.join(QUEUE,'catalog.json'));return {ready:!!r,release:r?.release||c?.release||null,installed:fs.existsSync(matlabExe()),availableBlocks:c?.blocks?.length||0,idleExitMinutes:60,simulationRun:false};}

let starting;
export async function warm(){
  if(freshReady())return status();
  if(starting)return starting;
  starting=(async()=>{
    ensureDirs();
    const lock=path.join(QUEUE,'starting.lock');let owner=false;
    try{fs.writeFileSync(lock,String(process.pid),{flag:'wx'});owner=true;}catch{
      if(Date.now()-fs.statSync(lock).mtimeMs>240000){fs.unlinkSync(lock);fs.writeFileSync(lock,String(process.pid),{flag:'wx'});owner=true;}
    }
    try{
      if(owner){
        const exe=matlabExe();if(!fs.existsSync(exe))throw Error('MATLAB executable is not installed');
        const quote=p=>p.replaceAll("'","''");
        const code=`addpath('${quote(DIR)}');lingling_simulink_worker('${quote(QUEUE)}','${quote(path.join(DIR,'blocks.json'))}')`;
        const out=fs.openSync(path.join(QUEUE,'launcher.log'),'a');
        const child=spawn(exe,['-nosplash','-logfile',path.join(QUEUE,'matlab.log'),'-batch',code],{cwd:QUEUE,detached:true,windowsHide:true,stdio:['ignore',out,out]});
        child.on('error',e=>fs.writeFileSync(path.join(QUEUE,'start-error.txt'),e.message));
        child.unref();fs.closeSync(out);
      }
      const deadline=Date.now()+180000;
      while(Date.now()<deadline){if(freshReady())return status();await sleep(300);}
      throw Error('MATLAB startup timed out; see local Simulink diagnostics');
    }finally{if(owner){try{fs.unlinkSync(lock);}catch{}}}
  })().finally(()=>{starting=null;});
  return starting;
}

// No expressions, workspace variables, callbacks, paths, or MATLAB code can be passed.
const NUMERIC=/^(?:\[\s*)?(?:[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|[-+]?Inf)(?:[\s,;]+(?:[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?|[-+]?Inf))*(?:\s*\])?$/;
const enums={IconShape:['round','rectangular'],Multiplication:['Element-wise(K.*u)','Matrix(K*u)','Element-wise(.*)','Matrix(*)'],Controller:['PID','PI','PD','P','I'],TimeDomain:['Continuous-time','Discrete-time'],LimitOutput:['on','off'],WaveForm:['sine','square','sawtooth','random'],Function:['min','max'],Criteria:['u2 >= Threshold','u2 > Threshold','u2 ~= 0'],Operator:['exp','log','log10','square','sqrt','reciprocal','pow','hypot','rem','mod','transpose','hermitian','sin','cos','tan','asin','acos','atan','atan2','sinh','cosh','tanh']};
export function validateSpec(input){
  if(!input||!Array.isArray(input.blocks)||input.blocks.length<1||input.blocks.length>45)throw Error('Use 1 to 45 blocks');
  if(!Array.isArray(input.lines)||input.lines.length>100)throw Error('Use at most 100 connections');
  const title=String(input.title||'').slice(0,160);if(/[\x00-\x08]/.test(title))throw Error('Invalid title');
  const ids=new Set();
  const blocks=input.blocks.map(b=>{
    if(!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(b.id)||ids.has(b.id))throw Error('Block IDs must be unique ASCII identifiers');ids.add(b.id);
    const entry=sources.get(b.source)||BLOCKS.find(x=>x.name===b.source);if(!entry)throw Error('Unknown module; query qq_simulink_catalog first');
    const params={};
    for(const [key,raw] of Object.entries(b.params||{})){
      if(!entry.params.includes(key))throw Error(`Unsupported parameter ${entry.name}.${key}`);
      const value=String(raw).trim();if(value.length>240)throw Error('Parameter is too long');
      const signs=['Inputs','Outputs'].includes(key)&&/^(?:[+*\-/|]{1,20}|\d{1,2})$/.test(value);
      if(!(enums[key]?.includes(value)||signs||NUMERIC.test(value)))throw Error(`Parameter ${key} requires literal numeric values or a listed option; no expressions`);
      // Balanced brackets are required even though MATLAB will validate the numeric shape too.
      if(value.startsWith('[')!==value.endsWith(']'))throw Error('Unbalanced numeric vector');
      params[key]=value;
    }
    const out={id:b.id,source:entry.source,label:String(b.label||entry.name).slice(0,80),params,position:[],orientation:'right'};
    if(/[\/\x00-\x1f]/.test(out.label))throw Error('Invalid module label');
    if(b.position){if(b.position.length!==4||b.position.some(n=>!Number.isFinite(n)||n<0||n>5000)||b.position[2]<=b.position[0]||b.position[3]<=b.position[1])throw Error('Invalid block position');out.position=b.position;}
    if(b.orientation){if(!['left','right','up','down'].includes(b.orientation))throw Error('Invalid orientation');out.orientation=b.orientation;}
    return out;
  });
  const lines=input.lines.map(l=>{
    for(const p of [l.from,l.to]){const m=/^([A-Za-z][A-Za-z0-9_]*)\/([1-9][0-9]?)$/.exec(p);if(!m||!ids.has(m[1]))throw Error('Connection references an unknown block/port');}
    return {from:l.from,to:l.to,label:String(l.label||'').slice(0,60)};
  });
  const ports=new Set();for(const l of lines){if(ports.has(l.to))throw Error('Two connections cannot occupy the same input port');ports.add(l.to);}
  // Preserve a left-to-right forward path; DFS back-edges become feedback wires.
  const adjacent=new Map(blocks.map(b=>[b.id,[]])),incoming=new Map(blocks.map(b=>[b.id,0]));
  for(const l of lines){const from=l.from.split('/')[0],to=l.to.split('/')[0];adjacent.get(from).push(to);incoming.set(to,incoming.get(to)+1);}
  const state=new Map(),forward=new Map(blocks.map(b=>[b.id,[]])),order=[];
  function visit(id){state.set(id,1);for(const to of adjacent.get(id)){if(state.get(to)===1)continue;forward.get(id).push(to);if(!state.has(to))visit(to);}state.set(id,2);order.push(id);}
  for(const b of blocks)if(incoming.get(b.id)===0&&!state.has(b.id))visit(b.id);
  for(const b of blocks)if(!state.has(b.id))visit(b.id);
  const levels=new Map(blocks.map(b=>[b.id,0])),rows=new Map();
  for(const id of order.reverse())for(const to of forward.get(id))levels.set(to,Math.max(levels.get(to),levels.get(id)+1));
  for(const b of blocks){b.layoutColumn=levels.get(b.id);b.layoutRow=rows.get(b.layoutColumn)||0;rows.set(b.layoutColumn,b.layoutRow+1);}
  return {title,blocks,lines,autoLayout:input.autoLayout!==false};
}

export async function catalog(query=''){
  await warm();const c=read(path.join(QUEUE,'catalog.json'));const terms=String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  return {release:c.release,blocks:c.blocks.filter(b=>terms.every(q=>`${b.name} ${b.zh} ${b.source}`.toLowerCase().includes(q))),note:'Only modules confirmed in the local MATLAB are listed. Unlisted modules are not yet supported by this drawing tool.'};
}
export function imageFor(id){if(!/^[a-f0-9]{32}$/.test(id))throw Error('Invalid render ID');const record=read(path.join(QUEUE,id+'.json'));if(!record?.ok||!fs.existsSync(path.join(IMAGES,id+'.png')))throw Error('Rendered image not found');return {file:path.join(IMAGES,id+'.png'),record};}
export async function render(input){
  const start=Date.now(),wasWarm=!!freshReady();const spec=validateSpec(input);await warm();
  const local=read(path.join(QUEUE,'catalog.json'));
  for(const b of spec.blocks){const entry=local.blocks.find(x=>x.source===b.source);if(!entry)throw Error(`Module not installed locally: ${b.source}`);for(const p of Object.keys(b.params))if(!entry.params.includes(p))throw Error(`Parameter is not available in the installed MATLAB: ${p}`);}
  const hash=createHash('sha256').update('native-v3'+local.release+JSON.stringify(spec)).digest('hex').slice(0,32);
  const prev=read(path.join(QUEUE,hash+'.json'));
  if(prev?.ok&&fs.existsSync(path.join(IMAGES,hash+'.png')))return {...prev,cached:true,totalSeconds:(Date.now()-start)/1000};
  if(fs.readdirSync(QUEUE).filter(n=>n.endsWith('.request.json')).length>=3)throw Error('Drawing queue is busy; retry after the current jobs finish');
  const id=randomUUID(),requestFile=path.join(QUEUE,id+'.request.json'),resultFile=path.join(QUEUE,id+'.result.json');
  const request={...spec,id,output:path.join(IMAGES,hash+'.png')};
  fs.writeFileSync(requestFile+'.tmp',JSON.stringify(request));fs.renameSync(requestFile+'.tmp',requestFile);
  const deadline=Date.now()+120000;
  while(Date.now()<deadline){
    const result=read(resultFile);
    if(result){
      fs.unlinkSync(resultFile);
      if(!result.ok)throw Error('Simulink: '+result.error);
      const record={ok:true,renderId:hash,release:result.release,renderSeconds:result.renderSeconds,totalSeconds:(Date.now()-start)/1000,coldStart:!wasWarm,cached:false,blocks:result.blocks,simulationRun:false,modelSaved:false,createdAt:new Date().toISOString()};
      fs.writeFileSync(path.join(QUEUE,hash+'.json'),JSON.stringify(record,null,2));return record;
    }
    await sleep(150);
  }
  try{fs.unlinkSync(requestFile);}catch{}
  throw Error('Simulink rendering timed out; no image was sent');
}

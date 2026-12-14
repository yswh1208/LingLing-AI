import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {pathToFileURL} from 'node:url';

function jsonGet(port, headers) {
  return new Promise(resolve=>{
    const req=http.get({hostname:'127.0.0.1',port,path:'/api/agent/whoami',headers,agent:false},res=>{
      let text='';res.on('data',c=>{text+=c;if(text.length>16000)req.destroy()});
      res.on('end',()=>{try{resolve(res.statusCode===200?JSON.parse(text):null)}catch{resolve(null)}});
    });req.setTimeout(3000,()=>req.destroy());req.on('error',()=>resolve(null));
  });
}
export async function resolveLeisureRole(root,{key,token},probe=jsonGet) {
  if(!key||!token)throw Error('休闲工具需要本轮 key 和会话 token，不能默认使用零零书库');
  const hits=[];
  for(const role of ['lingling','feiyu','xiayizhou']){
    const dir=role==='lingling'?root:path.join(root,'runtime',role);
    let cfg;try{cfg=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8').replace(/^\uFEFF/,''))}catch{continue}
    if(cfg.teamInstance?.role!==role)continue;
    const who=await probe(cfg.consolePort,{'x-agent-token':token,'x-console-token':cfg.consoleToken});
    if(who?.ok&&who.key===key&&who.role===role&&who.account?.ok===true)hits.push({role,dir});
  }
  if(hits.length!==1)throw Error('休闲工具会话身份未核实或冲突，未读取任何角色的书库');
  return hits[0];
}
export async function routeLeisureTool(root,name,args){
  const {role,dir}=await resolveLeisureRole(root,args);
  const worker=await import(pathToFileURL(path.join(dir,'src/mcp-leisure.js')).href);
  const out=await worker.invokeLocalLeisure(name,args);
  return {...out,content:[{type:'text',text:'本次使用 '+role+' 自己的书架、进度、观看记录和笔记。'},...(out.content||[])]};
}

import fs from 'node:fs';import path from 'node:path';
const ROLES={lingling:{name:'零零',qq:'9001000001',port:3100},feiyu:{name:'大肥鱼',qq:'9001000002',port:3110},xiayizhou:{name:'夏以昼',qq:'9001000003',port:3120}};
export function createAdminHub(root,{fetchImpl=fetch}={}){
 function instance(role){const meta=Object.hasOwn(ROLES,role)?ROLES[role]:null;if(!meta)throw Error('未知角色');const dir=role==='lingling'?root:path.join(root,'runtime',role),cfg=JSON.parse(fs.readFileSync(path.join(dir,'config.json'),'utf8'));
  if(cfg.teamInstance?.role!==role||String(cfg.teamInstance?.botQQ)!==meta.qq||Number(cfg.consolePort)!==meta.port)throw Error('实例身份配置不一致');
  const token=cfg.consoleToken||fs.readFileSync(path.join(dir,'state/console-token'),'utf8').trim();if(!token)throw Error('实例未配置管理凭据');return {meta,cfg,token};}
 async function request(role,route,{method='GET',body,timeout=8000}={}){const {meta,token}=instance(role);const r=await fetchImpl('http://127.0.0.1:'+meta.port+route,{method,headers:{'x-console-token':token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(timeout)});let data;try{data=await r.json();}catch{throw Error('角色服务未返回有效数据');}return {status:r.status,data};}
 return async function handle(req,url,{readBody,sendJson}){
  if(url.pathname!=='/api/persona/hub')return false;
  if(req.headers['x-agent-token']!==undefined){sendJson({ok:false,error:'此入口仅限本机管理员面板'},403);return true;}
  try{
   const body=req.method==='POST'?await readBody():Object.fromEntries(url.searchParams),op=String(body.op||'status');
   if(op==='status'){
    if(req.method!=='GET'){sendJson({ok:false,error:'状态只支持GET'},405);return true;}
    const accounts=await Promise.all(Object.entries(ROLES).map(async([role,meta])=>{try{const {data,status}=await request(role,'/api/status');let identity=null;try{identity=(await request(role,'/api/team/send-guard',{timeout:3000})).data.identity||null;}catch{}return {role,name:meta.name,qq:meta.qq,online:status===200,modelReady:data.dshReady===true,mode:data.mode||'',paused:data.socialV2Paused===true,identityVerified:identity?.ok===true,actualQQ:identity?.actualQQ||'',notebookEnabled:data.features?.notebookEnabled===true,biliGroupReviewEnabled:data.features?.biliGroupReviewEnabled===true,styleReview:{enabled:data.features?.styleReviewEnabled===true,groupId:'9001000005',time:{lingling:'22:00',feiyu:'22:02',xiayizhou:'22:04'}[role],timezone:'Asia/Shanghai'}};}catch{return {role,name:meta.name,qq:meta.qq,online:false,modelReady:false,error:'服务暂不可用'};}}));sendJson({ok:true,accounts,localOnly:true});return true;
   }
   const role=String(body.role||'');if(!Object.hasOwn(ROLES,role)){sendJson({ok:false,error:'请选择有效角色'},400);return true;}
   let result;
   if(op==='control'&&req.method==='GET')result=await request(role,'/api/persona/control');
   else if(op==='issue'&&req.method==='POST')result=await request(role,'/api/persona/control',{method:'POST',body:{op:'issue',role,directive:body.directive,slot:body.slot,targetKey:body.targetKey||'all'}});
   else if(op==='cancel'&&req.method==='POST')result=await request(role,'/api/persona/control',{method:'POST',body:{op:'cancel',id:String(body.id||'')}});
   else if(op==='diary-accounts'&&req.method==='GET')result=await request(role,'/api/diary/accounts');
   else if(['diary-view','diary-search','diary-summarize'].includes(op)){
    const account=String(body.account||'');if(!/^private:[1-9]\d{0,11}(?:#xiayizhou)?$/.test(account)){sendJson({ok:false,error:'联系人标识无效'},400);return true;}
    if(op==='diary-view'&&req.method==='GET'){const date=String(body.date||'');if(date&&!/^\d{4}-\d{2}-\d{2}$/.test(date))throw Error('日期格式应为YYYY-MM-DD');result=await request(role,'/api/diary/view?'+new URLSearchParams({account,date}));}
    else if(op==='diary-search'&&req.method==='GET')result=await request(role,'/api/diary/search?'+new URLSearchParams({account,q:String(body.q||'').slice(0,300)}));
    else if(op==='diary-summarize'&&req.method==='POST')result=await request(role,'/api/diary/summarize',{method:'POST',body:{account},timeout:120000});
   }
   if(!result){sendJson({ok:false,error:'不支持的操作或请求方法'},400);return true;}
   sendJson(result.data,result.status);return true;
  }catch(e){const known=/未知角色|请选择|日期格式|联系人标识/.test(e.message);sendJson({ok:false,error:known?e.message:'角色服务请求失败，请检查该角色是否已启动'},known?400:502);return true;}
 };
}

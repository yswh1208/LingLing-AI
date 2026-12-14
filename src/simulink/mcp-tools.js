import fs from 'node:fs';
import {z} from 'zod';
import * as draw from './service.js';

export function registerSimulinkTools(server,{resolveInstance,agentApi}){
  async function owner(key,token){
    if(!token)throw Error('需要当前会话令牌');
    const {inst,who}=await resolveInstance({key,token});
    if(inst.role!=='lingling'||who?.key!==key||key!=='private:'+String(inst.config.ownerQQ))throw Error('Simulink 绘图仅供零零的主人私聊使用');
    await agentApi('/api/authorize/read',{method:'POST',headers:{'x-agent-token':token},body:JSON.stringify({key,token})},inst);
    return inst;
  }
  const auth={key:z.string(),token:z.string()};
  const text=value=>({content:[{type:'text',text:JSON.stringify(value,null,2)}]});
  const fail=error=>({isError:true,content:[{type:'text',text:String(error.message||error)}]});
  server.tool('qq_simulink_catalog','仅零零主人私聊：查本机 MATLAB R2025b 已确认存在、当前绘图工具支持的真实 Simulink 模块、库路径与可设置参数。首次可能启动 MATLAB。画图前先查，不编造不存在的模块；没列出只代表本工具暂不支持，不代表电脑没安装。',
    {...auth,query:z.string().max(100).optional()},async({key,token,query})=>{try{await owner(key,token);return text(await draw.catalog(query));}catch(e){return fail(e);}});
  server.tool('qq_simulink_status','仅零零主人私聊：查看原生 Simulink 出图服务是否预热、版本及已验证模块数量，不启动 MATLAB。',auth,
    async({key,token})=>{try{await owner(key,token);return text(draw.status());}catch(e){return fail(e);}});
  const block=z.object({id:z.string().describe('唯一英文ID，例如 plant'),source:z.string().describe('catalog 返回的 source 库路径或英文 name'),label:z.string().max(80).optional().describe('图中模块名，可中英双语，不含斜杠'),params:z.record(z.string(),z.string()).optional().describe('参数名必须来自 catalog，值只用数字、数字向量或枚举，不能用变量或表达式'),position:z.array(z.number()).length(4).optional().describe('可选 [left,top,right,bottom]'),orientation:z.enum(['left','right','up','down']).optional()});
  const line=z.object({from:z.string().describe('源模块ID/输出端口，如 step/1'),to:z.string().describe('目标模块ID/输入端口，如 sum/1'),label:z.string().max(60).optional()});
  server.tool('qq_render_simulink','根据已分析的题目，用本机真实 Simulink 模块渲染参考框图PNG。只临时排图，不运行仿真、不保存slx。必须先弄清传递函数、反馈符号和连线；题图不清晰要问主人。source/params 用 catalog 的真实值。返回图片预览和 renderId；尚未发到QQ，确认图后调用 qq_send_simulink。',
    {...auth,title:z.string().max(160).optional(),blocks:z.array(block).min(1).max(45),lines:z.array(line).max(100),autoLayout:z.boolean().optional().describe('默认true；所有模块明确提供position时可false保留指定布局')},
    async({key,token,...spec})=>{try{await owner(key,token);const result=await draw.render(spec);const {file}=draw.imageFor(result.renderId);return {content:[{type:'text',text:JSON.stringify(result,null,2)},{type:'image',mimeType:'image/png',data:fs.readFileSync(file).toString('base64')}]};}catch(e){return fail(e);}});
  server.tool('qq_send_simulink','仅将 qq_render_simulink 生成的原生框图发回当前主人私聊。renderId必须来自该工具，不能指定文件路径或收件人。只有成功回执后才算已发送。图是搭建参考，未运行仿真；模块参数可另用简短文字补充。',
    {...auth,renderId:z.string(),caption:z.string().max(300).optional()},async({key,token,renderId,caption})=>{try{const inst=await owner(key,token);const {file}=draw.imageFor(renderId);const result=await agentApi('/api/socialV2/send-image',{method:'POST',headers:{'x-agent-token':token},body:JSON.stringify({key,path:file,caption:caption||''}),timeoutMs:45000},inst);return text(result);}catch(e){return fail(e);}});
}

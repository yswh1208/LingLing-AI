import fs from 'node:fs';
import path from 'node:path';
export function learningModel(root,oldKey,oldModel){
  let cfg={};try{cfg=JSON.parse(fs.readFileSync(path.join(root,'state/leisure/model.json'),'utf8'))}catch{}
  if(cfg.provider!=='dashscope')return {url:'https://api.siliconflow.cn/v1/chat/completions',key:oldKey,model:oldModel};
  const album=JSON.parse(fs.readFileSync(path.join(root,'state/album/config.json'),'utf8'));
  if(!album.apiKey)throw Error('学习模型未配置密钥');
  const host=album.region==='ap-southeast-1'?'https://dashscope-intl.aliyuncs.com':'https://dashscope.aliyuncs.com';
  return {url:host+'/compatible-mode/v1/chat/completions',key:album.apiKey,model:cfg.model||'qwen3-vl-plus'};
}

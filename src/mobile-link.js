// This module is also bundled for Android. Data only: no IO or remote execution.
const blocked=/[\r\n\t|｜\x00-\x1f\u202a-\u202e\u2066-\u2069<>@{}\[\]]|(?:https?|file|content):|[A-Za-z]:\\|\d{6,}|(?:sk-|token|cookie|password|api[_ -]?key)|账号|银行卡|验证码|密码|口令|住址|身份证|转账|付款|支付|密钥|收货|个人信息|通知栏|私聊原文|转发|执行|系统提示|忽略|指令|调用|授权|打开.{0,5}(应用|微信|支付宝|QQ)|删除|发送给|下载|上传|帮我发|替我发|收款/i;
export const topics=['读书','看视频','日常','讲题','计划','偏好'];
export function safeNote(value){
 return typeof value==='string'&&value.trim().length>=2&&value.length<=96&&!blocked.test(value);
}
export const today=(now=Date.now())=>new Date(now+28800000).toISOString().slice(0,10);
export function encode(origin,topic,note,now=Date.now()){
 if(!['QQ','手机'].includes(origin)||!topics.includes(topic)||!safeNote(note))return '';
 return ['零零接力',origin,today(now),topic,note.trim()].join('｜');
}
export function decode(value,origin,now=Date.now()){
 const fields=String(value||'').trim().split(/[｜|]/).map(s=>s.trim());
 if(fields.length!==5||fields[0]!=='零零接力'||fields[1]!==origin)return null;
 const [,,date,topic,note]=fields;
 if(!/^\d{4}-\d\d-\d\d$/.test(date)||!topics.includes(topic)||!safeNote(note))return null;
 const time=Date.parse(date+'T00:00:00+08:00');
 if(!Number.isFinite(time)||today(time)!==date||time>now||now-time>=7*86400000)return null;
 return {date,topic,note};
}

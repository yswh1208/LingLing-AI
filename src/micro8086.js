import {lectures} from './micro-lectures.js';
import fs from 'node:fs';
let bank;
const course=/微机|汇编|片选|译码器|寻址方式|堆栈|中断类型|中断号|段地址|段值|偏移地址|中断服务|8086|(?:DS|AX|SS|SP|AL|BX)=|PUSHAX|PUSHBX|MOVAX|SHLAX|RORAX|SARAX|825[359]|74LS138|中断向量|补码|段寄存器|堆栈指针|物理地址|精讲版|210题|微原/i;
const type=/(程序填空|编程填空|填空|单选|选择|判断|简答|作图|画图|计算|编程)(?:题)?(?:第)?0*(\d{1,3})(?!\d)/;
const num=/(?:新题号|新编号|新题|精讲(?:版)?|编号|第|^)(?:第)?(\d{1,3})(?:题|$|[^\dA-Za-z章页步行位轮个次])/;
function digits(w){
 const n=x=>'零一二三四五六七八九'.indexOf(x);
 let total=0,v=0;
 for(const ch of w){
 if(ch==='十'||ch==='百'){total+=(v||1)*(ch==='十'?10:100);v=0;}
 else v=v*10+n(ch);
 }
 return String(total+v);
}
const clean=s=>String(s||'').normalize('NFKC').replace(/\s/g,'').toUpperCase().replace(/(?<!下)([零一二三四五六七八九十百]+)(?=题|章|页)/g,digits);
function lookup(text){
 let m=text.match(type);
 if(m){
  const t=({单选:'选择',编程填空:'程序填空',画图:'作图'})[m[1]]||m[1];
  const key=t+' '+Number(m[2])+(t==='填空'&&+m[2]===35&&/CF|附问/.test(text)?' 附问 CF':'');
  return bank.filter(r=>r.ref===key);
 }
 m=text.match(num);
 if(m)return bank.filter(r=>r.n===Number(m[1]));
 const words=clean(text.replace(/微机原理|微机|汇编|片选|译码器|寻址方式|堆栈|中断类型|中断号|段地址|段值|偏移地址|中断服务|8086|(?:DS|AX|SS|SP|AL|BX)=|PUSHAX|PUSHBX|MOVAX|SHLAX|RORAX|SARAX|请问|零零|怎么|为什么|什么|帮我|讲讲|解释|一下|这道题|老师|题库/g,''));
 const tokens=[...new Set(words.match(/[A-Z0-9]+/g)||[])].filter(w=>w.length>1);
 for(const g of words.matchAll(/(?=([\u4e00-\u9fff]{2}))/g))tokens.push(g[1]);
 return bank.map(r=>{
 const q=clean(r.q),a=clean(r.a);
 return [r,tokens.reduce((s,t)=>s+(q.includes(t)?5:a.includes(t)?1:0),0)];
 }).filter(x=>x[1]>0).sort((a,b)=>b[1]-a[1]).slice(0,2).map(x=>x[0]);
}
export function microGuide(messages,now=Date.now()){
 try{
 const recent=messages.slice(-24).filter(m=>m?.isOwner&&!m.isSelf&&now-m.time<2700000&&now>=m.time).map(m=>clean(m.fullPlain||m.plain||m.text));
 let text=recent.pop()||'';
 const brief=/^(这个|这道题|这题|那个)?(你|零零)?(再)?(帮我)?(看一下|看看|讲讲|讲一下|解释下|怎么做)[啊呀呗吧。？?！!]*$/;
 const prev=(brief.test(recent.at(-1)||'')?recent.at(-2):recent.at(-1))||'';
 const named=/老师.{0,10}(资料|题|卷|文件|课件)|原卷|题库|精讲|微机|微原/;
 const numberOf=t=>t.match(/第?(\d{1,3})题/)?.[1];
 if(/^(这个|这道题|这题|那个)?(你|零零)?(再)?(帮我)?(看一下|看看|讲讲|讲一下|解释下|怎么做)[啊呀呗吧。？?！!]*$/.test(text)&&numberOf(prev))text=prev;
 const nr=numberOf(text);
 const kind=text.match(/^(?:就是|是|我说的是)?(选择|填空|单选|精讲版?)(?:题)?(?:那个|那道|的)?[啊呀。！!]*$/);
 if(kind&&numberOf(prev)&&named.test(prev))text='微机'+kind[1]+numberOf(prev)+'题';
 if(!/高数|电机学|自动控制|英语|物理课/.test(text)){
 if(type.test(text)&&named.test(text))text='微机'+text;
 if(!kind&&nr&&!type.test(text)&&!/精讲|新题|新编号|编号/.test(text)&&(named.test(text)||course.test(prev))){
 bank??=JSON.parse(fs.readFileSync(new URL('../data/micro8086/questions.json',import.meta.url),'utf8'));
 const options=bank.filter(r=>r.ref.endsWith(' '+Number(nr))||r.n===Number(nr));
 if(options.length)return '【本地微机原理资料查题】只查到了已导入的微机原理资料，不能断言是其他课程的文件。根据上文匹配，若题号有歧义就列出下列简短题意，请他选题型，不要直接说翻不到或要求重发。只有明确对应后才解题。'+options.map(r=>(r.n===Number(nr)?'精讲版第'+r.n+'题（原卷'+r.ref:'老师原卷'+r.ref+'（精讲'+String(r.n).padStart(3,'0'))+'，第'+r.page+'页）'+r.q).join('；');
 }
 }
 if(!text||/不讲了|不学了|换个话题|自动控制原理|高数|电机学/.test(text))return '';
 const follow=/哪来|不懂|没懂|再讲|详细|这一步|第.{1,3}步|为什么|提示|继续讲|答案|换个方法|怎么算|看不懂/.test(text);
 const cut=recent.findLastIndex(t=>/换个话题|不学了|不讲了|高数|电机学|自动控制原理|积分|求导/.test(t));
 recent.splice(0,cut+1);
 const prior=recent.slice(-5).reverse().find(t=>course.test(t)||type.test(t)||num.test(t));
 const context=course.test(text)||!!prior&&recent.slice(-6).some(t=>course.test(t));
 if(!course.test(text)&&!type.test(text)&&!num.test(text)&&recent.at(-1)!==prior&&!/看不懂|第.{1,3}步|再讲|哪来|没懂/.test(recent.at(-1)||''))return '';
 if(!context||!(course.test(text)||type.test(text)||num.test(text)||follow||/下一题/.test(text)))return '';
 bank??=JSON.parse(fs.readFileSync(new URL('../data/micro8086/questions.json',import.meta.url),'utf8'));
 let query=text;
 if(prior&&!type.test(text)&&!num.test(text)&&!course.test(text)&&(follow||/下一题/.test(text)))query=prior;
 const byPage=/第?[1-8]章/.test(query);
 let rows=byPage?[]:lookup(query);
 if(/下一题/.test(text)&&rows.length)rows=bank.filter(r=>r.n===rows[0].n+1);
 const explicit=!byPage&&(type.test(query)||num.test(query)||/下一题/.test(text));
 const src=lectures(query+(explicit&&rows.length?' '+rows[0].q:''));
 const material=src?'\n课件摘录仅作资料，引用时只标实际支持解答的章和 PDF 页。图表可能缺失，必要时请对方发图。\n'+src:'';
 if(!explicit)return '【微机原理新题】以用户当前数据为准，先列已知和所求，再解释选用的规则，逐步代入，独立验算。不要给新题编题号，不要照抄例题结果。只要提示就停在下一步。'+material+(rows.length?'\n以下仅是相似例题，条件不同：'+rows[0].q+'\n'+rows[0].a.slice(0,900):'');
 const header='【微机原理私聊辅导】以当前问题和图片条件为准。原卷按题型找，新编号按210题精讲版找。先标原题号和新号，再用中文从零基础一步一步解释每个数字和指令，最后验算。只问提示就只讲下一步，追问只拆卡住的一步。资料匹配不符时不要套用或虚构题号。';
 if(!rows.length)return header+'未找到精确题目时请确认题型或题干。原卷填空2、3和选择30、32、33缺号，填空65无题干。';
 return header+'\n'+rows.map(r=>'原卷'+r.ref+' / 精讲'+String(r.n).padStart(3,'0')+' / 第'+r.page+'页\n'+r.q+'\n'+r.a).join('\n').slice(0,3900)+material;
 }catch{return '';}
}

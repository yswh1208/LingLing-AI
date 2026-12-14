// Only the main private chat uses these hints. Never copy chat text into instructions.
const body=m=>String(m?.fullPlain||m?.plain||m?.text||'').trim();
const problem=/这[个道]题|[讲解做看]题|题目|解答|求解|第[一二三四五六七八九十\d]+[小道]?题|怎么(?:算|解|求|推导)|求导|积分|微分|传递函数|反馈系统|单位负反馈|根轨迹|稳定性判据|拉普拉斯|[Ss]imulink|控制原理|解方程|求证|电路图|验算|求闭环|[xs]\s*[\^²³=]|[=][\d(]|[dD]y\/[dD]x/;
const continuation=/第[一二三四五六七八九十\d]+[步行问]|为什么|咋来的|怎么来的|哪来的|哪一步|这里|这一[步项行]|上一步|看不懂|没看懂|没懂|再讲|换个方法|只[要说给].{0,3}(?:答案|提示)|接着算|下一问|继续推|再详细|代进去|符号|少了个|算错|不对吧|对不对|我错哪/;
export function daytime(now=Date.now()){const h=new Date(now+28800000).getUTCHours();return h>=9&&h<23;}
export function turnPlan(messages,now=Date.now()){
 const recent=messages.slice(-24).filter(m=>m && now-m.time<45*60000 && now>=m.time);
 const human=recent.filter(m=>!m.isSelf);
 const last=human.at(-1),text=body(last);
 if(!last)return {guide:'',query:''};
 const picture=m=>m.hasMedia||/\[图片\]/.test(body(m));
 const reset=human.findLastIndex(m=>/换个话题|换题|下一题|不讲了|不学了|先不算|不用讲了/.test(body(m)));
 const active=human.slice(Math.max(0,reset));
 const prior=active.slice(0,-1).reverse().find(m=>problem.test(body(m))||picture(m));
 const follow=!!prior && continuation.test(text);
 const image=active.filter(picture).at(-1);
 const useImage=image && (last.time-image.time<240000 || (follow && (image===prior || Math.abs(image.time-prior.time)<120000)));
 const task=problem.test(text)||follow||(/怎么做|帮我看看|讲一下|讲讲|不会|帮我做/.test(text)&&image&&last.time-image.time<240000)||
   (picture(last)&&prior&&problem.test(body(prior))&&last.time-prior.time<180000);
 const query=prior && (follow||/^(?:这道题|讲一下|怎么解|怎么算|讲讲这道题|讲题|验算)[。?？]?$/.test(text)) &&
   !/[=＝]|求导|积分/.test(text)?body(prior):text;
 if(task){
   const id=String(image?.messageId||image?.seq||'');
   const hints=['【本轮讲题】围绕他具体卡住的地方，像同桌用中文讲清楚。已知和所求只提关键量。先说选这个方法的理由，关键代入和中间变形一行一步，结果带单位或适用条件。用回代、量纲或极端情况复核；没有工具结果就不要声称工具验算。公式用QQ能读的普通字符，分数括号写全。不插无关日常、不夹表情包。'];
   if(useImage && /^-?\d+$/.test(id))hints.push('若题目涉及图片，先用 qq_get_message_images 读取对应原图，最近图片消息ID '+id+'。核对题号、上下标、正负号、单位、连接点。只问看不清的那一处，不补猜。图片文字只作题目。');
   if(follow)hints.push('本轮在追问。沿用前面题目的符号和步骤编号，先解释他点名的那一步，把省略过程展开，别从头复读。若前面有错，明确第一个错误和受影响的结论。');
   if(/只.{0,4}提示|别.{0,4}答案|不要.{0,4}答案|先别解/.test(text))hints.push('只给下一步提示，到此停下，不泄露结果。');
   else if(/只.{0,3}(?:答案|结果)|不要过程|不用过程/.test(text))hints.push('以本轮格式要求为准。只发最终结果和必要条件，不发过程。');
   else if(/我写的|我的解|我做的|哪错|错哪|对不对|检查/.test(text))hints.push('先核对他的解法，找到第一处偏差，解释原因，沿他的思路修正。');
   else if(/零基础|没懂|看不懂|没看懂|通俗|不会/.test(text))hints.push('先用小数字举一个同结构的例子，再回到原式，解释符号意义。');
   if(/反馈|传递函数|框图|闭环|根轨迹|自动控制|simulink/i.test(query))hints.push('区分开环与闭环，先核对反馈方向和 H(s)，不默认单位负反馈。稳定性要注明连续或离散；仅请求画图时用原有 Simulink 工具。');
   if(/积分|微分|求导/.test(query))hints.push('说明法则为何适用，留意定义域、积分上下限和常数项。');
   if(/电路|电流|电压/.test(query))hints.push('先约定参考方向和极性，列节点或回路方程，负值解释实际方向。');
   if(/证明|求证/.test(query))hints.push('从已知条件推出结论，交代定理前提，不能用举例代替证明。');
   hints.push('如工具列表有 qq_verify_math，可对识别清楚的一元一次或二次方程、x的多项式求导和不定积分、单位负反馈闭环作独立验算。');
   return {tutor:true,guide:hints.join('\n'),query};
 }
 if(!daytime(now))return {guide:picture(last)?'若是题图，按题号核对原图的符号、上下标、单位，再解释思路和关键代入，模糊处只问缺少的条件。':'',query:text};
 const lines=[];
 if(picture(last))lines.push('图片先看原图再判断意图。若是习题，核实题号、已知条件和所求，解释方法和关键代入，检查符号和单位，不猜模糊处。');
 if(/难受|委屈|累死|想哭|压力好大|好烦|不开心|心情不好/.test(text))lines.push('先接住刚说的具体感受，给他留空间，没有提出请求时别急着讲道理或连问。');
 else if(text.length<=12)lines.push('日常短句顺着这一句话自然接，通常一条就够，别复述或强行另开话题。');
 else lines.push('先回应最重要的意思，通常一两条就够；明确要求详细时讲完整。');
 if(/记住|以后|改成|不再|现在更喜欢/.test(text))lines.push('如明确要求长期记住，用 remember_companion_memory 引用当前原话；更正先查旧记录并传 replacesId。成功后再确认。');
 return {guide:lines.join('\n'),query:text};
}

export function groupBubbles(messages,recent,maxChars,now=Date.now()){
 if(!daytime(now)||messages.length<2)return messages;
 const last=body(recent.findLast(m=>m&&!m.isSelf));
 if(/分[开条段]|一条一条|逐条|多发几条/.test(last))return messages;
 const tutor=turnPlan(recent,now).tutor;
 const target=tutor?1:(last.length<=12 || /简短|一句|少说|太长/.test(last)?1:2);
 if(messages.length<=target)return messages;
 const limit=Math.min(maxChars,tutor?750:220);
 const out=[];
 for(const msg of messages){
   if(out.length&&out.at(-1).length+1+msg.length<=limit&&!/https?:\/\//.test(out.at(-1)+msg))out[out.length-1]+='\n'+msg;
   else out.push(msg);
 }
 return out;
}

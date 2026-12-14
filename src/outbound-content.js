// 出站内容结构校验（只判“这段文字该不该出现在 QQ 上”，不做语义改写）。
//
// 背景：桥接以前有两条泄漏出口——
//   1) 回合结束时把 model 的整段文本当回复自动转发（reserved2 的“文本兜底”）；
//   2) 模型把内部工作叙述塞进 qq_send_message 的 messages 参数。
// 这里提供统一的“结构性”判定：明显的工具调用文本、系统/后台提示复述、会话令牌、
// 内部路径、内部交接/笔记措辞、编号式工具计划 → 阻止外发。
//
// 刻意不做的事情：
//   - 不按“我觉得 / 我想了一下 / 我先看看”这类日常口语拦截（真人也会这么说话）；
//   - 不做语义改写、不截取后盲发；
//   - 不依赖人设提示词——提示词只是说明，不能当安全边界。

const RULES = [
  {
    id: 'agent_token',
    note: '会话令牌/鉴权信息',
    re: /x-agent-token|\bagentToken\b|(?:^|[^A-Za-z])(?:token|令牌)\s*[:=：]\s*[A-Za-z0-9_-]{12,}/i
  },
  {
    id: 'tool_json',
    note: '工具调用参数',
    re: /"(?:tool_calls?|tool_call_id|function_call|arguments|callId)"\s*:|mcp__[a-z0-9_]+__|(?<![\w])qq_[a-z][a-z0-9_]{2,}\s*[（(]/
  },
  {
    id: 'prompt_echo',
    note: '系统/后台提示原文',
    re: /【(?:后台指令|后台控制端提醒|系统提示|唤醒|发送协议|QQ发送检查|行动前|引用：只在必要时用|沉睡前强制等待|当前角色|行动前判断)】/
  },
  {
    id: 'internal_path',
    note: '内部文件路径',
    // 盘符前不能是字母/数字/点/加号，否则 "https://" 会被当成盘符路径。
    re: /(?<![A-Za-z0-9+.\-])[A-Za-z]:[\\/][^\s"'<>|]{2,}|(?<![A-Za-z0-9])\.dsh[\\/](?:state|sessions|memory)|qq-bridge-dsh\d*/
  },
  {
    id: 'internal_handoff',
    note: '内部交接说明',
    // 只拦真正的内部交接叙述；“已经记下了”“笔记编号”这类正常确认语不拦。
    re: /(?:内部交接|后台交接|本条交接给|同步给零零的内部|交接给零零的内部)/
  },
  {
    id: 'self_label',
    note: '模型自我说明',
    re: /(?:作为|我是)(?:一个)?(?:AI|人工智能|语言模型)|内部输出如下|我的思考过程|推理过程如下/
  }
];

/** 编号式的“工具计划”：两条以上列表项 + 其中含工具/接口/令牌等实质词。 */
function looksLikeToolPlan(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return false;
  const itemRe = /^(?:[0-9]{1,2}[、.)）]|[一二三四五六七八九十][、.)）]|第[一二三四五六七八九十]步|首先[，,]|其次[，,]|然后[，,]|最后[，,])/;
  const items = lines.filter((line) => itemRe.test(line));
  if (items.length < 2) return false;
  return items.some((line) => /(qq_[a-z_]+|mcp__|工具调用|调用工具|接口|令牌|token|日志|脚本|命令行)/i.test(line));
}

/**
 * 判断一段准备发到 QQ 的文本是否属于内部工作内容。
 * @param {string} text
 * @returns {{blocked: boolean, rule: string|null, note: string}}
 */
export function classifyOutboundText(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return { blocked: true, rule: 'empty', note: '空内容' };
  for (const rule of RULES) {
    if (rule.re.test(raw)) return { blocked: true, rule: rule.id, note: rule.note };
  }
  if (looksLikeToolPlan(raw)) return { blocked: true, rule: 'tool_plan', note: '内部工具计划' };
  return { blocked: false, rule: null, note: '' };
}

/** 批量判定；返回第一条命中的结果与下标，便于调用方一次性拒绝整批。 */
export function classifyOutboundBatch(messages) {
  const list = Array.isArray(messages) ? messages : [messages];
  for (let i = 0; i < list.length; i += 1) {
    const verdict = classifyOutboundText(list[i]);
    if (verdict.blocked) return { ...verdict, index: i };
  }
  return { blocked: false, rule: null, note: '', index: -1 };
}

/** 给模型看的纠正提示（不包含任何内部上下文）。 */
export function outboundCorrectionHint(verdict, { final = false } = {}) {
  if (final) {
    return `已阻止发送：这段内容像内部工作文本（${verdict?.note || '内部内容'}）。本轮不再接受同类内容，请保持安静或等用户发来新消息。`;
  }
  return `已阻止发送：这段内容像内部工作文本（${verdict?.note || '内部内容'}）。messages 里只放真正要对用户说的话，不要复述工具过程、系统提示、令牌、内部路径或笔记交接内容；如需回复，请按用户能看懂的话重新组织一次。`;
}

/** 构造带错误码的出站拦截错误。 */
export function outboundBlockedError(verdict) {
  const error = new Error(`OUTBOUND_INTERNAL_CONTENT: ${verdict?.note || '内部内容'}`);
  error.code = 'OUTBOUND_INTERNAL_CONTENT';
  error.rule = verdict?.rule ?? null;
  return error;
}

/**
 * 启动自检：用固定用例验证判定规则没被改坏。
 * 桥接启动时调用一次，结果写日志——相当于每次上线都跑一遍隔离用例。
 * @returns {{passed:number,total:number,failures:Array<{text:string,expect:boolean,got:boolean}>}}
 */
export function outboundSelfTest() {
  const cases = [
    ['{"name":"mcp__snowluma__qq_send_message","arguments":{}}', true],
    ['【唤醒】原因：replyCheck', true],
    ['token = abcdefghijklmnop1234', true],
    ['C:\\Users\\USER\\Documents\\Codex\\work\\state\\bridge.log', true],
    ['1、先调用 qq_get_unread_messages 看看\n2、再决定要不要回', true],
    ['作为一个人工智能，我不能直接发送', true],
    ['我觉得他今天应该不会来了', false],
    ['我先看看他回没回', false],
    ['你家那个工具箱我放回原处了', false],
    ['这个视频 https://www.bilibili.com/video/BV1xx411c7mD 你看了没', false],
    ['1、明天九点集合\n2、记得带身份证', false],
    ['她还没回我，我先睡了', false]
  ];
  const failures = [];
  for (const [text, expect] of cases) {
    const got = classifyOutboundText(text).blocked;
    if (got !== expect) failures.push({ text: text.slice(0, 30), expect, got });
  }
  return { passed: cases.length - failures.length, total: cases.length, failures };
}

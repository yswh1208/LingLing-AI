const CANCEL = /(?:不要|别|不用|取消|停止|先不)(?:再)?(?:给我|帮我|继续)?(?:生图|生成|画图|画一张|发图|发照片|发图片|拍照|拍照片|拍个照|要图|要照片)/;
const REQUEST = /照片|自拍|拍(?:个|张|一张|一个)?照|(?:我要|想要|要看|给我|发我)(?:一张|张|个)?(?:图片|图)|生成.{0,12}(?:图|张|幅)|生(?:个|一张)?图|画(?:一张|张|个|幅)|绘制|发.{0,8}(?:图|照片)|看看你|再来一张|换一张|重新画|裸体|裸照|全裸|不穿|脱光|脱掉|露出|涩图|色图|h图|H图|福利图|来(?:着|张|一张|个)?(?:裸体|裸照|图|照片)|给(?:我)?(?:来|发)?(?:一张|张|个)?(?:图|照片)/i;
const AFFIRM = /^(?:那|你|就)?(?:发|来吧|发吧|来|可以|行)(?:吧|啊|呀|呗)?$/;
const WINDOW_MS = 30 * 60 * 1000;
const textOf = (m) => String(m?.plain || m?.text || '').replace(/\s+/g, '');

export function generationRequest(messages, { now = Date.now(), sourceMessageId } = {}) {
  const incoming = (messages || []).filter((m) => m && !m.isSelf && !m.hasForward
    && Number(m.time) <= now && now - Number(m.time) < WINDOW_MS);
  const lastCancel = incoming.findLastIndex((m) => CANCEL.test(textOf(m)));
  const matches = incoming.filter((m, i) => i > lastCancel && (REQUEST.test(textOf(m)) || AFFIRM.test(textOf(m))));
  let request = sourceMessageId
    ? matches.find((m) => String(m.messageId) === String(sourceMessageId))
    : matches.at(-1);
  // 传了旧/失效 sourceMessageId 时，若本会话仍有新的有效索图，回落到最新一条，避免“旧ID超时”卡死。
  if (!request && sourceMessageId && matches.length) request = matches.at(-1);
  if (!request?.messageId) {
    if (lastCancel >= 0) throw Error('用户已取消图片请求；需要新的明确图片请求');
    throw Error('未找到本会话30分钟内的真实图片请求；请提供原始sourceMessageId');
  }
  return request;
}

export function photoCapabilityHint({ persona, enabled, paused, unlimited, sourceMessageId } = {}) {
  if (!['lingling', 'feiyu', 'xiayizhou'].includes(persona)) return '';
  return '\n【本账号图片能力】已提供qq_list_photos和qq_send_photo，使用本账号独立相册与参考图。'
    + (enabled ? '生图已启用；' : '生图当前关闭；')
    + (paused ? '当前生图暂停；' : '')
    + (unlimited ? '管理员已取消每日生图次数上限；' : '次数按服务端相册配置；')
    + '发已有图片用相册imageId；要新图用imageId="generate:具体场景"，sourceMessageId填真实索图消息ID，保持本轮key/token。'
    + '“拍个照”“我要图”“发照片”“裸体图/裸照”“来张图”“那你发”都是可处理的索图表达。生成角色配图不需要实体摄像头，相册为空也不代表不能生成。'
    + '只有工具返回成功且有messageId才算图片发出。形象检查失败、接口错误和发送失败是不同结果，要按真实返回处理；'
    + '未通过形象检查的图不能发送，可说明这张没画好并提供本角色已合格的旧图，不编造“没有镜头”“没有生图能力”。'
    + '对方要新图时应实际调用工具，不能只描述画面或承诺下次；不把生成图称为现实拍摄。'
    + (sourceMessageId ? '本轮可核对的真实索图消息ID=' + sourceMessageId + '；已发送过则不重复。' : '') + '\n';
}

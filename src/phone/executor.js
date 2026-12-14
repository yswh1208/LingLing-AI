// 电话执行器：把"拨号 / 等接通 / 挂断"抽象出来，便于先模拟验证。
// 说明（已实测）：NapCat 4.18.41 的 OneBot 接口没有 send_call，也没有通话状态事件，
// 因此真实拨号必须依赖独立的 QQ 客户端自动化执行器（UIA/桌面点击）。
// 本文件的 'uia' 后端目前是**未验证**的骨架：没有在真机上跑通过，不会假装能拨。

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function capabilityReport() {
  return {
    onebotSendCall: false,     // 实测：不支持的Api send_call
    callStateEvents: false,    // 实测：没有通话状态事件
    hangupApi: false,
    realExecutor: 'uia-not-verified',
    note: '真实拨号需要 QQ 客户端桌面自动化；当前仅有 mock 后端可用于验证调度逻辑'
  };
}

// 模拟执行器：可按脚本"接听/不接听"，用于验证状态机和超时
export function createMockExecutor({ answerDelayMs = 1200, autoAnswer = true } = {}) {
  let state = 'idle';
  return {
    name: 'mock',
    async dial(targetQQ) {
      state = 'dialing';
      return { ok: true, state };
    },
    async waitAnswered(timeoutMs) {
      if (!autoAnswer) { await sleep(Math.min(timeoutMs, 200)); return { answered: false, state: 'no_answer' }; }
      await sleep(Math.min(answerDelayMs, timeoutMs));
      state = 'answered';
      return { answered: true, state };
    },
    async hangup() {
      state = 'hungup';
      return { ok: true, state };
    },
    async status() { return { state }; }
  };
}

// 真实执行器（未验证）：保留接口，明确抛错，不静默假装成功
export function createUiaExecutor() {
  return {
    name: 'uia',
    async dial() { throw new Error('真实拨号执行器尚未验证：需要 QQ 客户端自动化，未在真机跑通前不会拨号'); },
    async waitAnswered() { throw new Error('真实通话状态检测尚未验证'); },
    async hangup() { throw new Error('真实挂断尚未验证'); },
    async status() { return { state: 'unknown' }; }
  };
}

export function pickExecutor(name) {
  return name === 'uia' ? createUiaExecutor() : createMockExecutor();
}

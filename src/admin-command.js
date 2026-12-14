// 管理员 QQ 指令的程序化处理：保存、回执、审计。
// 设计约束：
// - 指令由程序直接处理，不依赖模型生成回执，也不受 AI/记忆引擎是否在线影响；
// - 只有保存成功才回复“已保存”，并注明作用角色；
// - 保存失败回复失败原因（脱敏后）；
// - 保存成功但回执发送失败，单独审计记录，绝不改口成“未保存”；
// - 同一 message_id 重试不重复创建指令。

const ROLE_LABEL = { lingling: '零零', feiyu: '大肥鱼', xiayizhou: '夏以昼' };

export function roleLabel(role) {
  return ROLE_LABEL[role] || String(role || '未知');
}

export function sanitizeError(error) {
  return String(error?.message ?? error ?? '未知错误')
    .replace(/[A-Za-z]:\\[^\s'"<>]+/g, '[路径已隐藏]')
    .replace(/https?:\/\/\S+/g, '[链接已隐藏]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

function existingBySource(teamControl, command) {
  if (command?.type !== 'issue' || !command.sourceId) return null;
  const rows = Array.isArray(teamControl?.data?.commands) ? teamControl.data.commands : [];
  return rows.find((c) => c && c.sourceId != null && String(c.sourceId) === String(command.sourceId)) || null;
}

export async function runAdminCommand({ teamControl, command, ownerQQ, send, onSaved, log, record }) {
  const ownerKey = teamControl.ownerKey;
  const audit = (line) => {
    try { record?.(line); } catch { /* 审计写入失败不影响主流程 */ }
  };
  const notice = async (text) => {
    try {
      await send(ownerKey, Number(ownerQQ), text);
      return true;
    } catch (error) {
      audit(`回执发送失败：${sanitizeError(error)}`);
      try { log?.(`[admin-command] 回执发送失败：${sanitizeError(error)}`); } catch { /* ignore */ }
      return false;
    }
  };

  const duplicate = existingBySource(teamControl, command);
  let saved = null;
  try {
    saved = duplicate || (command.type === 'issue'
      ? teamControl.issue(command, { sourceId: command.sourceId })
      : teamControl.cancel(command.id));
  } catch (error) {
    const reason = sanitizeError(error);
    audit(`保存失败 type=${command.type} reason=${reason}`);
    const receiptSent = await notice(`指令未保存：${reason}`);
    return { ok: false, saved: false, receiptSent, reason };
  }

  // 保存成功后的副作用（刷新目标会话等）不允许改变“已保存”的结论。
  try {
    onSaved?.(saved);
  } catch (error) {
    audit(`保存后处理失败（不影响保存结果）id=${saved?.id} reason=${sanitizeError(error)}`);
  }

  const id = saved?.id || '';
  const role = saved?.role || command.role || '';
  const scope = saved?.targetKey === 'all' ? '该角色全部会话' : String(saved?.targetKey || '');
  const text = command.type === 'issue'
    ? `指令已保存：${id}（作用角色：${roleLabel(role)}${scope ? '，范围：' + scope : ''}）。管理员最高优先级，将在角色下次运行时生效。`
    : `指令已撤销：${id}。`;

  audit(`${duplicate ? '重复提交沿用原指令' : '已保存'} id=${id} role=${role} source=${command.sourceId || command.id || ''}`);
  const receiptSent = await notice(text);
  if (!receiptSent) audit(`已保存但回执未送达 id=${id} role=${role}`);
  return { ok: true, saved: true, receiptSent, command: saved, duplicate: Boolean(duplicate) };
}

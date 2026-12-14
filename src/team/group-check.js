import { TEAM_ROLES, TEAM_ACCOUNTS, verifyLogin } from './accounts.js';

/** 只读群成员核验：登录账号、群是否在列表、机器人是否是群成员。 */
export async function checkTeamGroup(config, client, { groupId } = {}) {
  const gid = String(groupId || config?.groups?.adminTeam || '');
  if (!/^[1-9]\d{0,11}$/.test(gid)) throw new Error('缺少有效管理群号');
  const accounts = [];
  for (const role of TEAM_ROLES) {
    const instance = config.accounts[role];
    const expected = TEAM_ACCOUNTS[role];
    if (!instance || String(instance.botQQ) !== expected.qq) {
      accounts.push({ role, botQQ: expected.qq, status: 'config_error', error: '实例配置缺失或账号不符' });
      continue;
    }
    if (!instance.enabled) {
      accounts.push({ role, botQQ: instance.botQQ, status: 'disabled', error: '' });
      continue;
    }
    let login = null, groups = null, member = null;
    try { login = await client.call(instance, 'get_login_info', {}); } catch (error) {
      accounts.push({ role, botQQ: instance.botQQ, status: 'login_error', error: String(error?.message ?? error).slice(0, 160) });
      continue;
    }
    const loginValue = login?.data?.user_id ?? login?.user_id ?? login?.data?.userId;
    const verified = verifyLogin(instance.botQQ, loginValue);
    if (!verified.ok) {
      accounts.push({ role, botQQ: instance.botQQ, actualQQ: String(loginValue || ''), status: 'account_mismatch', error: verified.reason });
      continue;
    }
    try { groups = await client.call(instance, 'get_group_list', {}); } catch (error) {
      accounts.push({ role, botQQ: instance.botQQ, actualQQ: String(loginValue), status: 'group_list_error', error: String(error?.message ?? error).slice(0, 160) });
      continue;
    }
    const list = Array.isArray(groups?.data) ? groups.data : [];
    const found = list.find((g) => String(g.group_id ?? g.groupId ?? '') === gid);
    if (!found) {
      accounts.push({ role, botQQ: instance.botQQ, actualQQ: String(loginValue), status: 'not_in_group', error: 'get_group_list 中没有该群' });
      continue;
    }
    try { member = await client.call(instance, 'get_group_member_info', { group_id: Number(gid), user_id: Number(instance.botQQ), no_cache: true }); } catch (error) {
      accounts.push({ role, botQQ: instance.botQQ, actualQQ: String(loginValue), status: 'member_check_error', groupName: found.group_name || '', error: String(error?.message ?? error).slice(0, 160) });
      continue;
    }
    const memberQQ = member?.data?.user_id ?? member?.data?.userId;
    const isMember = String(memberQQ || '') === String(instance.botQQ);
    accounts.push({
      role, botQQ: instance.botQQ, actualQQ: String(loginValue),
      status: isMember ? 'member' : 'member_mismatch',
      groupName: String(found.group_name || ''),
      memberCount: Number(found.member_count ?? 0),
      error: isMember ? '' : '群成员接口返回的账号不匹配'
    });
  }
  const enabled = accounts.filter((a) => a.status !== 'disabled');
  return {
    ok: enabled.length > 0 && enabled.every((a) => a.status === 'member'),
    groupId: gid,
    accounts,
    members: accounts.filter((a) => a.status === 'member').map((a) => a.role),
    missing: accounts.filter((a) => a.status !== 'member' && a.status !== 'disabled').map((a) => a.role),
    note: '只读 get_login_info/get_group_list/get_group_member_info；未发送群消息'
  };
}

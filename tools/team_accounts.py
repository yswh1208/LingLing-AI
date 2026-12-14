"""Three independent QQ accounts; no automatic logout or QR refresh."""
from __future__ import annotations
from pathlib import Path
import hashlib
import urllib.error
from concurrent.futures import ThreadPoolExecutor

ACCOUNTS = {
    'lingling': {'name':'零零','qq':'9001000001','web':6099,'console':3100},
    'feiyu': {'name':'大肥鱼','qq':'9001000002','web':6109,'console':3110},
    'xiayizhou': {'name':'夏以昼','qq':'9001000003','web':6119,'console':3120},
}

class NapApiError(RuntimeError):
    pass

class NapAuthError(NapApiError):
    pass

class TeamAccounts:
    def __init__(self, controller):
        self.c=controller
        self.credentials={}
    def settings(self,role):
        meta=ACCOUNTS[role]
        directory=self.c.repo if role=='lingling' else self.c.repo/'runtime'/role
        config=self.c.read_config(directory/'config.json')
        binding=config.get('teamInstance',{})
        if binding.get('role')!=role or str(binding.get('botQQ',''))!=meta['qq'] or int(config.get('consolePort',0))!=meta['console']:
            raise RuntimeError(meta['name']+'的实例配置不一致，已停止自动连接')
        return directory,config
    def webui_file(self,role):
        if role!='lingling':return self.c.repo/'state/team/napcat'/role/'config/webui.json'
        version=self.c.read_config(self.c.napcat/'versions/config.json')['curVersion']
        return self.c.napcat/'versions'/version/'resources/app/napcat/config/webui.json'
    def nap_call(self,role,endpoint,payload=None):
        base='http://127.0.0.1:'+str(ACCOUNTS[role]['web'])+'/api'
        # NapCat的后台凭证只有一小时有效期；未授权既可能是HTTP 401，也可能是HTTP 200里的业务错误。
        # 只在明确未授权时重新认证并重试一次，不重试普通业务失败或超时。
        for attempt in range(2):
            if role not in self.credentials:
                token=self.c.read_config(self.webui_file(role))['token']
                result=self.c.request(base+'/auth/login',{'hash':hashlib.sha256((token+'.napcat').encode()).hexdigest()},timeout=2)
                data=result.get('data') if isinstance(result,dict) else None
                if not isinstance(data,dict) or not isinstance(data.get('Credential'),str) or not data['Credential']:
                    raise NapAuthError('后台验证凭证更新失败')
                self.credentials[role]=data['Credential']
            try:
                result=self.c.request(base+endpoint,payload or {},{'Authorization':'Bearer '+self.credentials[role]},timeout=2)
            except urllib.error.HTTPError as error:
                if error.code not in (401,403):raise
                self.credentials.pop(role,None)
                if attempt:raise NapAuthError('后台验证凭证更新后仍未通过') from None
                continue
            if not isinstance(result,dict):raise NapApiError('QQ后台接口返回格式异常')
            unauthorized=str(result.get('message') or result.get('msg') or '').strip().lower()=='unauthorized'
            if unauthorized:
                self.credentials.pop(role,None)
                if attempt:raise NapAuthError('后台验证凭证更新后仍未通过')
                continue
            if result.get('code')!=0 or 'data' not in result or result['data'] is None:
                raise NapApiError('QQ后台接口暂时返回异常')
            return result['data']
    def actual_qq(self,role):
        _,cfg=self.settings(role)
        data=self.c.request(cfg['snowluma']['httpUrl'].rstrip('/')+'/get_login_info',{},
            {'Authorization':'Bearer '+cfg['snowluma'].get('accessToken','')},timeout=2)
        return str((data.get('data') or {}).get('user_id',''))
    def console_call(self,role,endpoint,payload=None):
        directory,cfg=self.settings(role)
        token=cfg.get('consoleToken') or (directory/'state/console-token').read_text(encoding='utf-8').strip()
        return self.c.request('http://127.0.0.1:'+str(ACCOUNTS[role]['console'])+endpoint,
            payload,{'x-console-token':token},timeout=5)
    def bridge_status(self,role):
        return self.console_call(role,'/api/status')
    def set_paused(self,role,paused):
        if not isinstance(paused,bool):raise ValueError('暂停状态必须是布尔值')
        result=self.console_call(role,'/api/socialV2/activity',{'paused':paused})
        if result.get('ok') is not True or result.get('paused') is not paused:
            raise RuntimeError('服务没有确认暂停状态，请刷新后重试')
        confirmed=self.console_call(role,'/api/socialV2/activity')
        if confirmed.get('paused') is not paused:
            raise RuntimeError('暂停状态核对失败，请刷新后重试')
        return paused
    @staticmethod
    def connection_error(error):
        if isinstance(error,NapApiError):return str(error)
        if isinstance(error,urllib.error.HTTPError):return '接口返回 HTTP '+str(error.code)
        if isinstance(error,(TimeoutError,urllib.error.URLError)):return '接口超时或暂时不可达'
        return '配置或接口数据异常'
    def account_status(self,role):
        meta=ACCOUNTS[role];row={**meta,'role':role,'qq_ok':False,'chat_ok':False,'bridge_online':False,'login_needed':False,'status':'QQ服务未启动','chat':'桥接未连接'}
        try:
            directory,cfg=self.settings(role)
        except (OSError,ValueError,KeyError,TypeError,RuntimeError):
            row.update(status='实例配置不一致，请查看日志',config_error=True)
            return row
        try:
            if self.c.is_port_open(meta['web']):
                login=self.nap_call(role,'/QQLogin/CheckLoginStatus')
                if login.get('isLogin') and login.get('coreReady') and not login.get('isOffline'):
                    actual=self.actual_qq(role);row['actual_qq']=actual
                    if actual==meta['qq']:row.update(qq_ok=True,status='已登录')
                    elif actual:row.update(status='账号不符，已停止自动处理',identity_mismatch=True)
                    else:row.update(status='正在核验QQ身份')
                else:row.update(status='等待重连' if login.get('loginPhase')=='reconnecting' else '需要扫码登录',login_needed=True)
        except (OSError,ValueError,KeyError,TypeError,RuntimeError) as error:
            row['status']='QQ身份待确认：'+self.connection_error(error)
        # QQ身份核验暂时失败时，仍然读取桥接状态，不能把两个故障混成“正在连接”。
        try:
            if self.c.is_port_open(meta['console']):
                data=self.bridge_status(role)
                row['bridge_online']=True
                access=self.c.routing_check(data,cfg)
                ready=data.get('dshReady') is True and data.get('replyEngine')=='bridge' and data.get('mode')=='reserved2' and access
                row['chat_ok']=bool(ready and row['qq_ok'])
                row['paused']=data.get('socialV2Paused') is True
                row['notebook']=data.get('notebook') or {}
                row['review']=data.get('review') or {}
                row['learn']=data.get('learn') or {}
                row['chat']=('AI已暂停' if row['paused'] else '聊天就绪' if row['chat_ok']
                    else '模型未连接' if not data.get('dshReady') else '模型已连接，QQ身份待确认'
                    if access and data.get('mode')=='reserved2' and data.get('replyEngine')=='bridge' else '桥接配置需要核对')
        except (OSError,ValueError,KeyError,TypeError,RuntimeError) as error:
            row['chat']='桥接状态读取失败：'+self.connection_error(error)
        return row
    def status(self):
        with ThreadPoolExecutor(max_workers=len(ACCOUNTS)) as pool:
            rows=dict(zip(ACCOUNTS,pool.map(self.account_status,ACCOUNTS)))
        qq=all(r['qq_ok'] for r in rows.values());chat=all(r['chat_ok'] for r in rows.values())
        paused=any(r.get('paused') for r in rows.values())
        extras=self.c.is_port_open(6185)
        # “服务连接正常”和“AI 当前允许回复”必须分开：暂停时服务仍算就绪，但不能说可以去聊天。
        return {'accounts':rows,'qq_ok':qq,'chat_ok':chat,'paused':paused,'extras_ok':extras,
            'qq_login_needed':any(r['login_needed'] for r in rows.values()),
            'qq':'三人已登录' if qq else '部分账号需要连接',
            'chat':'AI已暂停（服务正常，不会自动回复）' if chat and paused else '三人聊天就绪' if chat else '部分聊天服务未就绪',
            'extras':'已运行' if extras else '等待连接','fallback':not chat and extras,
            'chat_ready':qq and chat and extras and not paused,
            'all_ready':qq and chat and extras and not paused}

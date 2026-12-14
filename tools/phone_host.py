import shutil, datetime as dt, hashlib, http.server, io, ipaddress, json, os, re, secrets, ssl, subprocess, sys, tarfile, threading, time
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec

ROOT=Path(__file__).resolve().parents[1]
HOME=Path(os.environ['LOCALAPPDATA'])/'LinglingPhone'
STATE=ROOT/'state/phone-session'
DEST=Path.home()/'Desktop/零零手机端'
def now(): return int(time.time()*1000)
def save(file,data):
    tmp=file.with_suffix('.tmp')
    tmp.write_text(json.dumps(data),'utf8')
    tmp.replace(file)
def read(file):
    try:return json.loads(file.read_text('utf8'))
    except (OSError,ValueError):return {}

def build(home,dest):
    home.mkdir(parents=True,exist_ok=True)
    dest.mkdir(parents=True,exist_ok=True)
    crt,key=home/'desktop.pem',home/'private.pem'
    if not key.exists():
        k=ec.generate_private_key(ec.SECP256R1())
        key.write_bytes(k.private_bytes(ser.Encoding.PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
    if not crt.exists():
        k=ser.load_pem_private_key(key.read_bytes(),None)
        dn=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,'lingling.local')])
        t=dt.datetime.now(dt.timezone.utc)
        c=(x509.CertificateBuilder().subject_name(dn).issuer_name(dn).public_key(k.public_key())
           .serial_number(x509.random_serial_number()).not_valid_before(t-dt.timedelta(days=1))
           .not_valid_after(t+dt.timedelta(days=1095)).add_extension(x509.SubjectAlternativeName([x509.DNSName('lingling.local')]),False)
           .add_extension(x509.BasicConstraints(ca=False,path_length=None),True).sign(k,hashes.SHA256()))
        crt.write_bytes(c.public_bytes(ser.Encoding.PEM))
    meta=json.loads((ROOT/'mobile/lingling-go/package.json').read_text('utf8'))
    meta.update(version='2.1.0',name='dsh-lingling-connect',description='零零局域网或 Tailscale 配对、接题与验算',files=['index.js','desktop.pem','cordis.patch.yml'])
    pkg=dest/'dsh-lingling-connect-2.1.0.tgz'
    with tarfile.open(pkg,'w:gz',format=tarfile.USTAR_FORMAT) as tar:
        for name,data in {'package.json':json.dumps(meta).encode(),'index.js':(ROOT/'mobile/connect/index.js').read_bytes(),
                          'desktop.pem':crt.read_bytes(),'cordis.patch.yml':b'- insert:\n    - id: lingling-connect\n      name: dsh-lingling-connect\n'}.items():
            info=tarfile.TarInfo('package/'+name)
            info.size=len(data)
            tar.addfile(info,io.BytesIO(data))
    return pkg

class Session:
    def __init__(self,state):
        self.state=state
        state.mkdir(parents=True,exist_ok=True)
        self.lock=threading.Lock()
        self.end=now()+3600000
        self.share=False
        self.pending=self.active=''
        self.deadline=0
    def tick(self):
        if self.active:
            save(self.state/'online.json',dict(session=self.sid,start=self.start,until=min(self.end,now()+12000)))
        if now()>self.deadline:self.pending=''
        if read(self.state/'task.json').get('until',0)<=now():
            for f in ('task.json','answer.json'):(self.state/f).unlink(missing_ok=True)
    def approve(self,code):
        with self.lock:
            if self.pending and self.pending[:10]==code and self.deadline>now() and now()<self.end:
                self.active,self.pending=self.pending,''
                self.sid=secrets.token_hex(16)
                self.start=now()
                self.tick()
    def close(self):
        with self.lock:
            self.end=0
            for f in ('online.json','task.json','answer.json'):(self.state/f).unlink(missing_ok=True)
    def process(self,d):
        with self.lock:
            key=d.get('key')
            if now()>=self.end or not isinstance(key,str) or not re.fullmatch('[a-f0-9]{64}',key):return dict(ok=False)
            digest=hashlib.sha256(key.encode()).hexdigest()
            a=d.get('action')
            if not self.active and a=='配对':
                if self.deadline<=now():self.pending,self.deadline=digest,now()+60000
                return dict(ok=False,pending=self.pending==digest,message='核对电脑显示的配对码，一致才允许。若无配对码请一分钟后重试。')
            if not secrets.compare_digest(self.active,digest):return dict(ok=False,error='尚未授权，请检查电脑窗口。')
            if a=='配对':return dict(ok=True)
            if a in ('共享记忆','查看共享','自动记忆','更正共享'):
                if not self.share:return dict(ok=False,error='请在电脑开启协作前勾选共享记忆')
                node=shutil.which('node.exe') or Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
                payload=json.dumps([str(self.state.parent.parent),a,d.get('topic'),d.get('note')])
                code="import {sharedNote} from './src/lingling-mobile.js';import fs from 'node:fs';const [root,...args]=JSON.parse(fs.readFileSync(0,'utf8'));console.log(JSON.stringify(sharedNote(root,'手机',...args)))"
                try:
                    out=subprocess.check_output([str(node),'--input-type=module','-e',code],cwd=ROOT,input=payload,encoding='utf8',timeout=5,creationflags=subprocess.CREATE_NO_WINDOW)
                    return json.loads(out)
                except (OSError,ValueError,subprocess.SubprocessError):return dict(ok=False,error='电脑端记忆库暂不可用')
            task=read(self.state/'task.json')
            valid=task.get('session')==self.sid and task.get('until',0)>now() and read(self.state/'answer.json').get('id')!=task.get('id')
            if a=='任务':
                if valid:return dict(ok=True,id=task['id'],source=task['source'],message='告知用户发起端。仅在得到授权后看题，或请用户输入。展示公式，等本人同意回传后交题。')
                return dict(ok=False,error='当前没有待交题目')
            if a!='验算' and not (a=='交题' and valid and task['id']==d.get('id')):return dict(ok=False,error='任务已失效')
            q=d.get('formula')
            if isinstance(q,str):q=q.replace('²','^2').replace('³','^3')
            if not isinstance(q,str) or not re.fullmatch(r'[0-9xsGyf()（） =＝+\-−*/^×÷.,，:：求导数不定积分单位负反馈开环闭传递函]{1,170}',q) or re.search('[0-9]{6}',q):
                return dict(ok=False,error='只收简短公式，不含长数字或其他文字。')
            try:
                answer=subprocess.check_output([sys.executable,'-X','utf8','-c','from lingling_math import verify; import sys; print(verify(sys.stdin.read()))'],
                    cwd=ROOT/'src',input=q,encoding='utf8',timeout=5,creationflags=subprocess.CREATE_NO_WINDOW).strip()
            except subprocess.SubprocessError:answer=''
            if not answer:return dict(ok=False,error='未能核验，请检查公式。支持一二次方程、多项式求导或积分等。')
            if a=='交题':
                if now()>=min(self.end,task['until']) or read(self.state/'task.json').get('id')!=task['id']:return dict(ok=False,error='已过期')
                save(self.state/'answer.json',dict(id=task['id'],formula=q,answer=answer))
            return dict(ok=True,answer=answer,submitted=a=='交题')

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        try:
            n=int(self.headers['Content-Length'])
            if not 0<n<=2048 or self.path!='/':raise ValueError()
            reply=self.server.session.process(json.loads(self.rfile.read(n)))
        except Exception:reply=dict(ok=False)
        body=json.dumps(reply).encode()
        self.send_response(200)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

class Server(http.server.HTTPServer):
    allow_reuse_address=False
    def get_request(self):
        sock,addr=super().get_request()
        sock.settimeout(4)
        return self.ctx.wrap_socket(sock,server_side=True),addr
def server(ip,port,home,state):
    ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(home/'desktop.pem',home/'private.pem')
    srv=Server((ip,port),Handler)
    srv.ctx=ctx
    srv.session=Session(state)
    return srv

def gui():
    import tkinter as tk
    from tkinter import messagebox
    w=tk.Tk()
    w.title('零零  ·  手机协作')
    w.configure(bg='#f4f6ff',padx=26,pady=22)
    def label(s,size=12):
        l=tk.Label(w,text=s,font=('Microsoft YaHei UI',size),bg='#f4f6ff',fg='#223460',justify='left')
        l.pack(anchor='w',pady=6)
        return l
    label('手机看题与共享记忆',18)
    label('默认连接 60 分钟，关闭窗口即断开。跨网需两端连接同一 Tailscale 网络。\n首次请在手机导入 dsh-lingling-connect-2.1.0.tgz。')
    def lookup(alias):
        try:
            return subprocess.check_output(['powershell.exe','-NoProfile','-Command',f"(Get-NetIPAddress -InterfaceAlias '{alias}' -AddressFamily IPv4 -ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress; exit 0"],creationflags=subprocess.CREATE_NO_WINDOW,timeout=6).decode().strip()
        except (OSError,subprocess.SubprocessError,UnicodeError):return ''
    ip=lookup('WLAN')
    extended=tk.BooleanVar(value=False)
    duration=tk.Checkbutton(w,text='本次延长至 12 小时（电脑需保持唤醒）',variable=extended,bg='#f4f6ff')
    duration.pack(anchor='w')
    share=tk.BooleanVar(value=False)
    check=tk.Checkbutton(w,text='本次允许配对手机自动读写六个共享话题（保留多条，断开后记录保留）',variable=share,bg='#f4f6ff')
    check.pack(anchor='w')
    entry=tk.Entry(w,font=('Consolas',15))
    entry.insert(0,ip)
    entry.pack(anchor='w')
    status=label('默认使用 Wi-Fi，出门前可选择 Tailscale 地址配对。')
    code=label('',16)
    srv=None
    def stop():
        if srv:
            srv.session.close()
            srv.shutdown()
            srv.server_close()
        w.destroy()
    def refresh():
        s=srv.session
        if now()>=s.end:return stop()
        if s.lock.acquire(False):
            try:
                s.tick()
                code.config(text=s.pending[:10])
                allow.config(state='normal' if s.pending else 'disabled')
                if s.active:
                    msg='已连接，请在 QQ 主号私聊或桌面说「手机看题」。'
                    if (STATE/'task.json').exists():msg='等待手机说「接电脑任务」，核对公式后交题。'
                    if (STATE/'answer.json').exists():msg='已验算，回发起端问「手机结果」。'
                    status.config(text=msg)
                elif s.pending:status.config(text='核对手机上的 10 位配对码，完全一致才允许。')
                else:status.config(text='在手机本机对话说「用 lingling_connect 配对 '+ipaddr+'」')
            finally:s.lock.release()
        w.after(1000,refresh)
    ipaddr=''
    def start():
        nonlocal srv,ipaddr
        ipaddr=entry.get().strip()
        try:
            addr=ipaddress.IPv4Address(ipaddr)
            if addr in ipaddress.ip_network('100.64.0.0/10'):
                if ipaddr!=lookup('Tailscale'):raise ValueError()
            elif not any(addr in ipaddress.ip_network(net) for net in ['10.0.0.0/8','192.168.0.0/16','172.16.0.0/12']):raise ValueError()
            srv=server(ipaddr,38642,HOME,STATE)
            if extended.get():srv.session.end=now()+12*3600000
            for widget in (duration,lan,vpn):widget.config(state='disabled')
            srv.session.share=share.get()
            check.config(state="disabled")
        except (OSError,ValueError):
            return messagebox.showerror('无法开启','请检查本机 Wi-Fi 或 Tailscale 地址、证书，或是否已开启另一个窗口。')
        entry.config(state='readonly')
        begin.config(state='disabled')
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        refresh()
    def button(s,fn):
        b=tk.Button(w,text=s,command=fn,font=('Microsoft YaHei UI',12),padx=14,pady=6)
        b.pack(fill='x',pady=4)
        return b
    def select_address(alias):
        value=lookup(alias)
        if not value:
            return messagebox.showinfo('未找到地址','请在电脑和手机登录同一 Tailscale 网络后重试。' if alias=='Tailscale' else '请检查 Wi-Fi 连接。')
        entry.delete(0,'end')
        entry.insert(0,value)
        status.config(text='已选择 '+alias+'，请开启协作并在手机配对。')
    vpn=button('跨网 · 使用 Tailscale 地址',lambda:select_address('Tailscale'))
    lan=button('本地 · 使用 Wi-Fi 地址',lambda:select_address('WLAN'))
    begin=button('开启本次协作',start)
    allow=button('配对码一致，允许这台手机',lambda:srv.session.approve(code.cget('text')))
    allow.config(state='disabled')
    button('断开并关闭',stop)
    w.protocol('WM_DELETE_WINDOW',stop)
    if '--check-ui' in sys.argv:
        w.withdraw()
        w.after(100,stop)
    w.mainloop()

if __name__=='__main__':
    if '--build' in sys.argv:print(build(HOME,DEST))
    else:gui()

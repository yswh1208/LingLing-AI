"""Local one-click controller for Lingling. No model credentials are bundled."""
from __future__ import annotations

import argparse
import ctypes
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import queue
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser

TITLE = "零零 · 一键启动"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
NEW_GROUP = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)



def routing_is_safe(data, config):
    owner='9001000004'
    if str(data.get('ownerQQ',''))!=owner or str(config.get('ownerQQ',''))!=owner or config.get('allowAllWhenEmpty') is True:
        return False
    def ids(values):return {str(x) for x in values}
    if ids(data.get('allowGroups',[]))!=ids(config.get('allow',{}).get('groups',[])):
        return False
    users=ids(data.get('allowPrivate',[]));expected=ids(config.get('allow',{}).get('private',[]))
    if users!=expected or owner not in users:return False
    binding=config.get('teamInstance')
    if binding:
        from team_accounts import ACCOUNTS
        meta=ACCOUNTS.get(binding.get('role'))
        return bool(meta and str(binding.get('botQQ',''))==meta['qq'])
    if users!={owner} or config.get('friendAccess',{}).get('acceptedFriends') is True:
        profile=config.get('conversationProfiles',{})
        return profile.get('enabled') is True and profile.get('friendRole')=='dafeiyu-friend' and profile.get('friendPreset')=='dafeiyu-friend'
    return True


def find_workspace(explicit=None):
    if explicit:
        candidates = [Path(explicit).resolve()]
    else:
        start = Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
        candidates = [start, *list(start.parents)[:6]]
    for candidate in candidates:
        if (candidate / "work/ai-companion/data/cmd_config.json").is_file() and (candidate / "work/qq-bridge-dsh015/config.json").is_file():
            return candidate
    raise RuntimeError("找不到零零的配置目录。请使用原来的桌面快捷方式，或把程序放回配置文件夹。")


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def port_open(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.7):
            return True
    except OSError:
        return False


class Controller:
    def __init__(self, root, notify=lambda *args: None):
        self.root = Path(root)
        self.repo = self.root / "work/qq-bridge-dsh015"
        self.home = self.root / "work/dsh-qq-test-home"
        self.napcat = self.root / "work/napcat/installer/NapCat.52230.Shell"
        self.memory = self.root / "work/ai-companion/data/plugin_data/astrbot_plugin_lifememory"
        self.logs = self.root / "work/companion-launcher/logs"
        self.logs.mkdir(parents=True, exist_ok=True)
        self.notify = notify
        self.children = []
        self._credential = None
        self._nap_port = 6099
        self._http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self._lock = threading.Lock()
        self._last_helper = 0.0
        self._last_start = {}
        self._last_recovery_attempt = 0.0
        self._console_guard_started = False
        self.node = Path(os.environ.get("CODEX_PRIMARY_RUNTIME_NODE", ""))
        fallback = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe"
        if not self.node.is_file() or self.node.name.lower() != "node.exe":
            self.node = fallback
        self.python = Path(r"C:\Users\USER\AppData\Local\Programs\Python\Python312\python.exe")
        self.astrbot = self.python.parent / "Scripts/astrbot.exe"
        self.snapshot = None
        from team_accounts import TeamAccounts
        self.read_config=read_json
        self.is_port_open=port_open
        self.routing_check=routing_is_safe
        self.team=TeamAccounts(self)

    def log(self, message):
        text = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S}  {message}"
        with (self.logs / "launcher.log").open("a", encoding="utf-8") as stream:
            stream.write(text + "\n")
        self.notify("log", text)

    def request(self, url, payload=None, headers=None, timeout=4):
        request_headers = dict(headers or {})
        if payload is not None:
            request_headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=json.dumps(payload).encode("utf-8") if payload is not None else None, headers=request_headers)
        with self._http.open(request, timeout=timeout) as response:
            return json.load(response)

    def nap_call(self, endpoint, payload=None, role='lingling'):
        return self.team.nap_call(role,endpoint,payload)

    def login_qr(self, refresh=False, role="lingling"):
        def call(endpoint):
            return self.nap_call(endpoint) if role=="lingling" else self.nap_call(endpoint,role=role)
        status = call("/QQLogin/CheckLoginStatus")
        if status.get("isLogin") and status.get("coreReady") and not status.get("isOffline"):
            actual=self.team.actual_qq(role)
            from team_accounts import ACCOUNTS
            if actual!=ACCOUNTS[role]["qq"]:
                return {"message":"当前登录账号与所选角色不符，请核对；启动器不会自动退出或换号。"}
            return {"online": True}
        if status.get("qrLoginAccepted"):
            return {"pending": True, "message": "手机已确认，QQ正在初始化，本窗口会自动更新。"}
        reconnect_message = "QQ登录服务正在重连，尚未提供二维码。请确认校园网已认证；也可先连接手机热点，本窗口会自动再试。"
        if status.get("loginPhase") == "reconnecting" and not refresh:
            return {"pending": True, "message": reconnect_message}
        if refresh:
            data = call("/QQLogin/RefreshQRcode")
            if isinstance(data, dict) and data.get("restarting"):
                return {"pending": True, "message": reconnect_message}
            value = data.get("qrcodeurl", "") if isinstance(data, dict) else ""
        else:
            data = call("/QQLogin/GetQQLoginQrcode")
            value = data.get("qrcode", "") if isinstance(data, dict) else ""
        if not isinstance(value, str) or not value or len(value) > 16384:
            if status.get("loginError"):
                return {"message": "QQ登录尚未完成，请在「查看日志」中查看登录错误，或点击刷新重试。"}
            return {"pending": True, "message": "QQ还没有返回二维码，正在等待。网络恢复后会自动重试，也可点击刷新二维码。"}
        return {"qr": value}

    def status(self):
        result=self.team.status()
        self.snapshot=result
        self.notify('status',result)
        return result

    def child_env(self):
        env = dict(os.environ)
        env["DSH_HOME"] = str(self.home)
        env["QQ_BRIDGE_SKIP_DSH_INSTALL"] = "1"
        env["NO_PROXY"] = "localhost,127.0.0.1,::1"
        for key in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
            env.pop(key, None)
        for key in list(env):
            if key.startswith("_PYI_") or key == "_MEIPASS2":
                env.pop(key, None)
        for key in ("PYTHONHOME", "PYTHONPATH", "TCL_LIBRARY", "TK_LIBRARY"):
            if getattr(sys, "frozen", False) and str(getattr(sys, "_MEIPASS", "")) in env.get(key, ""):
                env.pop(key, None)
        env["PYTHONUTF8"] = "1"
        env["POWERSHELL_TELEMETRY_OPTOUT"] = "1"
        env["DSH_TELEMETRY_DISABLED"] = "1"
        env["PATH"] = str(self.node.parent) + os.pathsep + env.get("PATH", "")
        return env

    def launch(self, label, args, cwd):
        executable = Path(args[0])
        if not executable.is_file():
            raise RuntimeError(f"{label}的启动文件不存在。请点「查看日志」检查原安装位置。")
        # A retry cannot create another copy while a previous startup is still pending.
        previous = self._last_start.get(label)
        if previous and time.monotonic() - previous[0] < 90 and (time.monotonic()-previous[0]<30 or previous[1].poll() is None):
            return previous[1]
        filename = {"QQ接口": "qq-start.log", "空间和提醒": "astrbot-start.log", "聊天与记忆": "bridge-start.log"}.get(label, "service-start.log")
        with (self.logs / filename).open("ab") as out:
            frozen_home = getattr(sys, "_MEIPASS", None) if os.name == "nt" and getattr(sys, "frozen", False) else None
            if frozen_home:
                ctypes.windll.kernel32.SetDllDirectoryW(None)
            try:
                child = subprocess.Popen([str(x) for x in args], cwd=str(cwd), env=self.child_env(),
                                         stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                         creationflags=NO_WINDOW | NEW_GROUP, close_fds=True)
            finally:
                if frozen_home:
                    ctypes.windll.kernel32.SetDllDirectoryW(str(frozen_home))
        self.children.append(child)
        self._last_start[label] = (time.monotonic(), child)
        self.log(f"正在启动{label}…")
        return child

    def ensure_started(self, timeout=100):
        if not self._lock.acquire(blocking=False):
            return self.snapshot or {}
        try:
            self.notify("busy", True)
            if not self._console_guard_started:
                pythonw = self.python.with_name('pythonw.exe')
                self.launch('QQ后台窗口隐藏', [pythonw, self.repo/'tools/napcat-console-guard.py'], self.repo)
                self._console_guard_started = True
            current = self.status()
            if current["all_ready"]:
                self.log("全部服务已经运行，直接复用，可以去QQ聊天了。")
                return current
            if not port_open(6185):
                self.launch("空间和提醒", [self.astrbot, "run"], self.root / "work/ai-companion")
            from team_accounts import ACCOUNTS
            for role,meta in ACCOUNTS.items():
                if not port_open(meta['web']) and not self.login_process_running(meta['qq']):
                    self.team.credentials.pop(role,None)
                    if role=='lingling':
                        self.launch('零零QQ接口',[self.napcat/'NapCatWinBootMain.exe',meta['qq']],self.napcat)
                    else:
                        self.launch(meta['name']+'QQ接口',[self.node,self.repo/'scripts/team-login.mjs',role,'start'],self.repo)
            if not port_open(3181):
                self.launch('共享模型服务',[self.node,self.repo/'tools/dsh-coordinator.mjs','ensure','--source','launcher-ui'],self.repo)
            if any(not port_open(meta['console']) for meta in ACCOUNTS.values()):
                self.launch('三角色聊天桥接',[self.node,self.repo/'tools/team-launcher.mjs','start','all'],self.repo)
            deadline = time.monotonic() + timeout
            previous = None
            while time.monotonic() < deadline:
                current = self.status()
                state = (current["qq"], current["chat"], current["extras"])
                if state != previous:
                    self.log(" · ".join(state))
                    previous = state
                if current["all_ready"]:
                    self.log("三人连接完成，可以去QQ聊天了。")
                    return current
                rows=current.get('accounts') or {}
                if rows and all(r.get('bridge_online') for r in rows.values()) and current['extras_ok']:
                    self.log('桥接服务均已启动；各角色的登录、模型和暂停状态会继续自动刷新。')
                    return current
                if current["qq_login_needed"] and port_open(3100) and current["extras_ok"]:
                    self.log("部分QQ登录已过期，请点击对应角色的「登录」；已在线的账号无需重登。")
                    return current
                time.sleep(1.5)
            self.log("还有服务没有就绪；可点「重新连接」重试，或打开日志查看。")
            return current
        except (OSError, ValueError, KeyError, RuntimeError) as error:
            # Only our own concise startup errors go to the UI; raw logs stay local.
            message = str(error) if isinstance(error, RuntimeError) else "启动遇到问题，请打开日志检查。"
            self.log(message)
            self.notify("error", message)
            return self.snapshot or {}
        finally:
            self.notify("busy", False)
            self._lock.release()

    def login_process_running(self, qq):
        # Check the actual account process before interpreting a missing port as a crash.
        command = "Get-CimInstance Win32_Process -Filter \"Name='NapCatWinBootMain.exe'\" | Select-Object ExecutablePath,CommandLine | ConvertTo-Json -Compress"
        try:
            result = subprocess.run(['powershell.exe','-NoProfile','-Command',command], capture_output=True,
                                    text=True, encoding='utf-8', errors='replace', timeout=15, creationflags=NO_WINDOW)
            if result.returncode:
                return True  # Cannot verify: never create another QQ blindly.
            rows = json.loads(result.stdout.strip() or '[]')
        except (OSError, subprocess.TimeoutExpired, ValueError):
            return True
        if isinstance(rows, dict): rows = [rows]
        import re
        return any(str(r.get('ExecutablePath') or '').lower() == str(self.napcat/'NapCatWinBootMain.exe').lower()
                   and re.search(r'(?:^|\s)' + re.escape(str(qq)) + r'(?:\s|$)',r.get('CommandLine') or '') for r in rows)

    def recovery_due(self):
        """Repair missing services, never resume AI or restart a running QQ account."""
        from team_accounts import ACCOUNTS
        if self._lock.locked():
            return False
        if any(r.get('identity_mismatch') for r in (self.snapshot or {}).get('accounts', {}).values()):
            return False
        now = time.monotonic()
        if now - self._last_recovery_attempt < 30:
            return False
        ports = [3181] + [m[k] for m in ACCOUNTS.values() for k in ('web', 'console')]
        if all(port_open(p) for p in ports):
            return False
        self._last_recovery_attempt = now
        return True

    def _account_action(self,role,label,operation):
        from team_accounts import ACCOUNTS
        if role not in ACCOUNTS:raise ValueError('未知角色')
        if not self._lock.acquire(blocking=False):
            self.notify('error','另一个连接操作还在进行，请稍后再试。')
            return False
        self.notify('busy',True)
        try:
            self.team.settings(role)
            operation()
            self.status()
            return True
        except (OSError,ValueError,KeyError,TypeError,RuntimeError,subprocess.TimeoutExpired) as error:
            message=str(error) if isinstance(error,RuntimeError) else '操作未完成，请查看运行日志后重试。'
            self.log(label+'失败：'+message)
            self.notify('error',label+'失败：'+message)
            return False
        finally:
            self.notify('busy',False)
            self._lock.release()

    def set_ai_paused(self,role,paused):
        from team_accounts import ACCOUNTS
        label=('暂停' if paused else '恢复')+ACCOUNTS[role]['name']+' AI'
        def change():
            self.team.set_paused(role,paused)
            self.log(label+'已生效。')
        return self._account_action(role,label,change)

    def _bridge_command(self,action,role):
        result=subprocess.run([str(self.node),str(self.repo/'tools/team-launcher.mjs'),action,role],
            cwd=str(self.repo),env=self.child_env(),capture_output=True,
            text=True,encoding='utf-8',errors='replace',timeout=45,creationflags=NO_WINDOW)
        if result.returncode:
            raise RuntimeError('桥接'+('停止' if action=='stop' else '启动')+'未成功，请查看桥接日志。')

    def restart_bridge(self,role,timeout=30):
        from team_accounts import ACCOUNTS
        label='重启'+ACCOUNTS[role]['name']+'桥接'
        def restart():
            directory,cfg=self.team.settings(role)
            try:before=self.team.bridge_status(role).get('socialV2Paused')
            except (OSError,ValueError,KeyError,TypeError):
                state=directory/'state/social-v2.json'
                before=read_json(state).get('paused',False) if state.is_file() else False
            self.log(label+'，正在重新连接聊天服务…')
            # CLI按实例脚本核验PID；不使用通配进程名，也不退出QQ或共享模型服务。
            self._bridge_command('stop',role)
            self._bridge_command('start',role)
            deadline=time.monotonic()+timeout
            while time.monotonic()<deadline:
                try:
                    data=self.team.bridge_status(role)
                    if data.get('dshReady') and data.get('replyEngine')=='bridge' and routing_is_safe(data,cfg):
                        if isinstance(before,bool) and data.get('socialV2Paused') is not before:
                            raise RuntimeError('桥接已启动，但暂停状态与重启前不一致，请核对。')
                        self.log(label+'完成，AI'+('保持暂停。' if before else '已就绪。'))
                        return
                except (OSError,ValueError,KeyError,TypeError):pass
                time.sleep(1)
            raise RuntimeError('桥接已请求启动，但模型尚未就绪，请查看角色状态和运行日志。')
        return self._account_action(role,label,restart)


class Launcher:
    def __init__(self, root, *, preview=False):
        import tkinter as tk
        from tkinter import ttk
        self.tk = tk
        if os.name == "nt":
            try:
                ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("Lingling.TeamLauncher")
            except OSError:
                pass
        self.window = tk.Tk()
        self.preview = preview
        self.window.title(TITLE + (" · 界面预览" if preview else ""))
        self.window.geometry("800x700")
        self.window.minsize(740, 650)
        self.window.configure(bg="#fff7fa")
        self.window.option_add("*Font", ("Microsoft YaHei UI", 10))
        self.events = queue.Queue()
        self.controller = Controller(root, lambda *x: self.events.put(x))
        icon = self.controller.repo / "tools/lingling.ico"
        if icon.is_file():
            try:
                self.window.iconbitmap(str(icon))
            except tk.TclError:
                pass
        self.checking = False
        self.busy = False
        self.closed = False
        self._mutex = None
        if os.name == "nt" and not preview:
            mutex_name = "Local\\LinglingLauncher_" + hashlib.sha256(str(root).lower().encode()).hexdigest()[:16]
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.CreateMutexW.restype = ctypes.c_void_p
            self._mutex = kernel.CreateMutexW(None, False, mutex_name)
            if ctypes.get_last_error() == 183:
                user = ctypes.windll.user32
                user.FindWindowW.restype = ctypes.c_void_p
                handle = user.FindWindowW(None, TITLE)
                if handle:
                    user.ShowWindow(handle, 9)
                    user.SetForegroundWindow(handle)
                self.window.destroy()
                self.closed = True
                return

        from launcher_ui import build
        build(self)
        self.window.protocol("WM_DELETE_WINDOW", self.close)
        self.window.after(100, self.drain)
        if not preview:
            self.window.after(250, self.start)
            self.window.after(5000, self.poll)
        else:
            self.window.after(250, self.poll)

    def open_notebook_dir(self, role):
        from team_accounts import ACCOUNTS
        meta = ACCOUNTS.get(role)
        if not meta: return
        directory = Path.home() / "Desktop" / "随手记录" / meta["name"]
        if not directory.is_dir(): return
        try: os.startfile(str(directory))
        except OSError: pass

    def open_fish_settings(self):
        if self.preview:
            return
        from fish_settings import FishSettings
        previous = getattr(self, 'fish_settings', None)
        if previous and previous.window.winfo_exists():
            previous.window.lift()
            return
        self.fish_settings = FishSettings(self.window, self.controller.root)

    def open_xia_settings(self):
        if self.preview:
            return
        from fish_settings import FishSettings
        previous = getattr(self, 'xia_settings', None)
        if previous and previous.window.winfo_exists():
            previous.window.lift()
            return
        self.xia_settings = FishSettings(self.window, self.controller.root, persona='xiayizhou')

    def open_qq_login(self, refresh=False, automatic=False, role=None):
        if getattr(self, "preview", False):
            return
        from team_accounts import ACCOUNTS
        role=role or getattr(self,"qr_role",None) or next((r for r,v in (self.controller.snapshot or {}).get("accounts",{}).items() if not v.get("qq_ok")),"lingling")
        if role not in ACCOUNTS:return
        if getattr(self,"qr_loading",False) and role==getattr(self,"qr_role",None):return
        changed=role!=getattr(self,"qr_role",None)
        self.qr_role=role
        self.qr_generation=getattr(self,"qr_generation",0)+1
        generation=self.qr_generation
        meta=ACCOUNTS[role]
        tk = self.tk
        if not getattr(self, "qr_window", None) or not self.qr_window.winfo_exists():
            self.qr_window = tk.Toplevel(self.window)
            self.qr_window.title("三账号QQ登录")
            self.qr_window.geometry("460x620")
            self.qr_window.resizable(False, False)
            self.qr_window.configure(bg="#F5F6FC")
            from launcher_ui import button
            switcher = tk.Frame(self.qr_window, bg="#F5F6FC")
            switcher.pack(fill="x", padx=24, pady=(20, 0))
            for item_role, item_meta in ACCOUNTS.items():
                button(switcher, item_meta["name"], lambda r=item_role: self.open_qq_login(role=r), compact=True).pack(side="left", expand=True, padx=3)
            self.qr_title=tk.StringVar()
            self.qr_account=tk.StringVar()
            tk.Label(self.qr_window, textvariable=self.qr_title, font=("Microsoft YaHei UI",16,"bold"), bg="#F5F6FC",fg="#242940").pack(pady=(20,8))
            tk.Label(self.qr_window, textvariable=self.qr_account, bg="#F5F6FC",fg="#7F859D").pack()
            self.qr_image_label = tk.Label(self.qr_window, bg="white", text="正在读取二维码…", width=38, height=16)
            self.qr_image_label.pack(pady=15)
            self.qr_message = tk.StringVar(value="请勿把登录二维码发给其他人。")
            tk.Label(self.qr_window, textvariable=self.qr_message, bg="#F5F6FC",fg="#7F859D",wraplength=380).pack()
            tk.Button(self.qr_window,text="刷新二维码",command=lambda:self.open_qq_login(True),bg="#7467ED",fg="white",bd=0,padx=20,pady=7).pack(pady=12)
        self.qr_title.set("用"+meta["name"]+"对应的手机QQ扫码")
        self.qr_account.set("账号 "+meta["qq"]+" · 扫码后在手机上确认")
        if changed:self.qr_image_label.configure(image="",text="正在检查所选账号…",width=38,height=16)
        if not automatic:
            self.qr_wait_started = time.monotonic()
        if getattr(self, "qr_retry_job", None):
            self.window.after_cancel(self.qr_retry_job)
            self.qr_retry_job = None
        self.qr_loading = True
        self.qr_window.lift()
        def load():
            try:
                data = self.controller.login_qr(refresh,role=role)
            except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                data = {"pending": True, "message": "暂时连不上本机QQ服务，正在重试。若持续如此，请点「重新连接」后再打开QQ登录。"}
            self.events.put(("qr", {"generation":generation,"data":data}))
        threading.Thread(target=load,daemon=True).start()

    def poll_qr(self):
        self.qr_retry_job = None
        if getattr(self, "qr_window", None) and self.qr_window.winfo_exists():
            self.open_qq_login(automatic=True)

    def show_qr(self, data):
        self.qr_loading = False
        if not getattr(self, "qr_window", None) or not self.qr_window.winfo_exists():
            return
        if data.get("online"):
            self.qr_photo = None
            self.qr_image_label.configure(image="",text="QQ已经登录\n现在不需要扫码",width=38,height=16)
            self.qr_message.set("可以关闭这个窗口，去QQ和当前角色聊天。")
        elif data.get("qr"):
            import qrcode
            from PIL import Image, ImageTk
            code = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,box_size=7,border=4)
            code.add_data(data["qr"])
            code.make(fit=True)
            image = code.make_image(fill_color="black",back_color="white").convert("RGB")
            modules = len(code.get_matrix())
            pixels = max(1, min(7, 300 // modules)) * modules
            image = image.resize((pixels,pixels),Image.Resampling.NEAREST)
            self.qr_photo = ImageTk.PhotoImage(image)
            self.qr_image_label.configure(image=self.qr_photo,text="",width=290,height=290)
            self.qr_message.set("扫码后在手机上确认，连接状态会自动更新。")
        else:
            self.qr_photo = None
            pending = bool(data.get("pending"))
            self.qr_image_label.configure(image="",text="正在连接QQ登录服务…" if pending else "暂时没有可用二维码",width=38,height=16)
            message = data.get("message","请稍后刷新二维码。")
            if pending and time.monotonic() - getattr(self, "qr_wait_started", 0) < 60:
                self.qr_retry_job = self.window.after(3000, self.poll_qr)
            elif pending:
                message += "\n等待已超过一分钟；可先切换手机热点，再点「刷新二维码」。"
            self.qr_message.set(message)

    def start(self):
        if self.preview:
            return
        if not self.busy and not self.checking:
            self.busy=True
            self.summary.set("正在连接三位伙伴…")
            from launcher_ui import refresh_controls
            refresh_controls(self)
            threading.Thread(target=self.controller.ensure_started, daemon=True).start()

    def control_account(self,role,action):
        if self.preview or self.busy:return
        from team_accounts import ACCOUNTS
        row=(self.controller.snapshot or {}).get('accounts',{}).get(role,{})
        if action=='pause' and not isinstance(row.get('paused'),bool):return
        self.busy=True
        self.active_action=(role,action)
        self.summary.set(('正在重启' if action=='restart' else '正在恢复' if row.get('paused') else '正在暂停')+ACCOUNTS[role]['name']+'…')
        from launcher_ui import refresh_controls
        refresh_controls(self)
        def run():
            success=False
            try:
                if action=='restart':success=self.controller.restart_bridge(role)
                else:success=self.controller.set_ai_paused(role,not row['paused'])
            finally:self.events.put(('control_done',success))
        threading.Thread(target=run,daemon=True).start()

    def recover(self):
        if self.closed or self.preview or self.busy or self.checking:
            return
        if self.controller.recovery_due():
            self.controller.log('检测到后台服务断开，自动补连（保留暂停和登录状态）。')
            self.start()

    def poll(self, once=False):
        if not self.closed and not self.busy and not self.checking:
            self.checking = True
            def check():
                try:
                    self.controller.status()
                finally:
                    self.events.put(("checked", None))
            threading.Thread(target=check, daemon=True).start()
        if not self.closed and not once:
            self.window.after(5000, self.poll)

    def drain(self):
        if self.closed:
            return
        while True:
            try:
                event, value = self.events.get_nowait()
            except queue.Empty:
                break
            if event == "busy":
                self.busy = value
                self.start_button.configure(state="disabled" if value else "normal", text="正在连接…" if value else "重新连接")
                from launcher_ui import refresh_controls
                refresh_controls(self)
            elif event == 'control_done':
                self.busy=False
                self.active_action=None
                from launcher_ui import refresh_controls,render_status
                refresh_controls(self)
                if value and self.controller.snapshot:render_status(self,self.controller.snapshot)
            elif event == "checked":
                self.checking = False
                self.window.after(200, self.recover)
            elif event == "status":
                if value.get("accounts",{}).get(getattr(self,"qr_role","lingling"),{}).get("qq_ok") and getattr(self,"qr_window",None) and self.qr_window.winfo_exists():
                    self.qr_message.set("QQ已登录，可以关闭此窗口去聊天了。")
                from launcher_ui import render_status
                render_status(self, value)
            elif event == "qr":
                if value.get("generation")==getattr(self,"qr_generation",0):self.show_qr(value["data"])
            elif event == "error":
                self.summary.set(value)
                self.summary_label.configure(fg="#b84471")
            elif event == "log":
                self.history.configure(state="normal")
                self.history.insert("end", value + "\n")
                self.history.see("end")
                self.history.configure(state="disabled")
        self.window.after(120, self.drain)

    def close(self):
        for name in ('fish_settings', 'xia_settings'):
            editor = getattr(self, name, None)
            if editor and editor.window.winfo_exists() and not editor.request_close():
                return
        self.closed = True
        self.window.destroy()

    def run(self):
        if not self.closed:
            self.window.mainloop()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace")
    parser.add_argument("--check", action="store_true", help="Read-only service status, no startup.")
    parser.add_argument("--ui-preview", action="store_true", help="Read-only UI preview; never starts services.")
    parser.add_argument("--start-only", action="store_true", help="Start services without showing the window.")
    parser.add_argument("--fish-settings", action="store_true", help="Open the friend persona editor.")
    parser.add_argument("--fish-settings-check", action="store_true", help="Read-only editor and Tk check.")
    parser.add_argument("--xia-settings", action="store_true", help="Open the Xia Yizhou persona editor.")
    parser.add_argument("--xia-settings-check", action="store_true", help="Read-only Xia editor and Tk check.")
    args = parser.parse_args()
    root = find_workspace(args.workspace)
    if args.xia_settings or args.xia_settings_check or Path(sys.executable).stem == '夏以昼设置':
        from fish_settings import FishSettings
        editor = FishSettings(None, root, hidden=args.xia_settings_check, persona='xiayizhou')
        if args.xia_settings_check:
            editor.window.update_idletasks()
            print(json.dumps({'editor_ready': True, 'persona': 'xiayizhou', 'characters': len(editor.text.get('1.0', 'end-1c')), 'title': editor.window.title()}, ensure_ascii=False))
            editor.window.destroy()
        else:
            editor.window.mainloop()
        return 0
    if args.fish_settings or args.fish_settings_check or Path(sys.executable).stem == '大肥鱼设置':
        from fish_settings import FishSettings
        editor = FishSettings(None, root, hidden=args.fish_settings_check)
        if args.fish_settings_check:
            editor.window.update_idletasks()
            print(json.dumps({'editor_ready': True, 'characters': len(editor.text.get('1.0', 'end-1c')), 'memes': len(editor.memes.items), 'owner_untouched': True}, ensure_ascii=False))
            editor.window.destroy()
        else:
            editor.window.mainloop()
        return 0
    if args.check or args.start_only:
        controller = Controller(root)
        result = controller.status() if args.check else controller.ensure_started()
        print(json.dumps({**result, "spawned": len(controller.children)}, ensure_ascii=False))
        return 0 if result.get("all_ready") else 2
    Launcher(root, preview=args.ui_preview).run()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception:
        import traceback
        try:
            root = find_workspace()
            log = root / "work/companion-launcher/logs/launcher-error.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text(traceback.format_exc(), encoding="utf-8")
        except Exception:
            pass
        if os.name == "nt":
            ctypes.windll.user32.MessageBoxW(None, "启动遇到问题，请从原配置文件夹运行，或查看启动器日志。", TITLE, 0x10)
        raise

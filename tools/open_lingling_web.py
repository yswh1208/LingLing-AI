"""Open the current local qq-test web address printed by DSH. No credentials saved."""
from pathlib import Path
import http.client
import re
import os
import sys
import subprocess
import socket

ROOT = Path(__file__).resolve().parents[2]
LOG = ROOT / 'dsh-qq-test-home/guard/logs/server-qq-test.out.log'
BASE = 'http://127.0.0.1:3181/'
def launch_url():
    with LOG.open('rb') as f:
        f.seek(max(0,LOG.stat().st_size-65536))
        matches = re.findall(rb'dsh web: http://127\.0\.0\.1:3181/\?token=([A-Za-z0-9._~%+-]+)\s*$',f.read(),re.M)
    if not matches:
        raise RuntimeError()
    target='/?token='+matches[-1].decode('ascii')
    conn=http.client.HTTPConnection('127.0.0.1',3181,timeout=5)
    try:
        conn.request('GET',target)
        response=conn.getresponse()
        if response.status not in (200,302,303,307,308):
            raise RuntimeError()
    finally:
        conn.close()
    return BASE+target[1:]

if __name__=='__main__':
    try:
        if '--ensure' in sys.argv:
            with socket.socket() as probe:
                probe.settimeout(1)
                if probe.connect_ex(('127.0.0.1',3181)):
                    node=Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe'
                    subprocess.run([str(node),str(Path(__file__).with_name('dsh-coordinator.mjs')),'ensure','--source','launcher-ui'],
                                   cwd=Path(__file__).resolve().parents[1],check=True,timeout=135,
                                   creationflags=subprocess.CREATE_NO_WINDOW,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        url=launch_url()
        if '--check' in sys.argv:
            print('DSH qq-test web entry OK')
        else:
            edge=Path(os.environ.get('ProgramFiles(x86)',r'C:\Program Files (x86)'))/'Microsoft/Edge/Application/msedge.exe'
            if edge.is_file():
                if '--app' in sys.argv:
                    profile=Path(os.environ['LOCALAPPDATA'])/'LinglingDSH'/'Window'
                    subprocess.Popen([str(edge),'--user-data-dir='+str(profile),'--no-first-run','--app='+url])
                else:
                    subprocess.Popen([str(edge),'--new-window',url])
            else:
                os.startfile(url)
    except Exception:
        if '--check' not in sys.argv and '--silent' not in sys.argv:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None,'零零的 DSH 暂时没有就绪。请先在原启动器启动零零，等连接成功后再打开。','零零 DSH',48)
        sys.exit(1)

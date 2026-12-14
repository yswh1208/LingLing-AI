"""启动器里「生图 / 日程」控制的执行层。

- 生图适配层：本地 127.0.0.1:17860 的通义万相 → OpenAI 兼容服务（tools/wanx-openai-shim.mjs）
- 生图工作室：<DSH_HOME>/image-studio/config.json 的 enabled
- 每日日程：<DSH_HOME>/daily-schedule/config.json 的 enabled

只做进程与 JSON 读写，不碰桥接业务。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

ROOT = Path(__file__).resolve().parent.parent
if getattr(sys, "frozen", False):
    from lingling_launcher import find_workspace
    ROOT = find_workspace() / "work" / "qq-bridge-dsh015"
SHIM = ROOT / "tools" / "wanx-openai-shim.mjs"
PORT = int(os.environ.get("SHIM_PORT", "17860"))
LOG = ROOT / "state" / "wanx-shim.log"

NODE_CANDIDATES = [
    Path(r"C:\Users\USER\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"),
    Path(r"C:\Users\USER\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe"),
]


def dsh_home() -> Path:
    if getattr(sys, "frozen", False):
        return ROOT.parent / "dsh-qq-test-home"
    env = os.environ.get("DSH_HOME")
    if env:
        return Path(env)
    return Path(os.environ.get("USERPROFILE") or Path.home()) / ".dsh"


def image_studio_config() -> Path:
    return dsh_home() / "image-studio" / "config.json"


def schedule_config() -> Path:
    return dsh_home() / "daily-schedule" / "config.json"


def library_dir() -> Path:
    return dsh_home() / "image-studio" / "library"


def node_exe() -> str:
    for candidate in NODE_CANDIDATES:
        if candidate.is_file():
            return str(candidate)
    found = shutil.which("node")
    return found or "node"


def _read_json(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return {}


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


# ---- 适配层进程 ----------------------------------------------------------------

def shim_pid() -> int | None:
    """按监听端口查进程号（只用系统自带 netstat，不依赖 psutil）。"""
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, errors="replace", timeout=8, creationflags=NO_WINDOW).stdout
    except Exception:
        return None
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 5 or "LISTENING" not in line:
            continue
        local = parts[1]
        if local.endswith(f":{PORT}"):
            try:
                return int(parts[-1])
            except ValueError:
                continue
    return None


def shim_running() -> bool:
    return shim_pid() is not None


def start_shim() -> tuple[bool, str]:
    if shim_running():
        return True, f"已经在跑（端口 {PORT}）"
    LOG.parent.mkdir(parents=True, exist_ok=True)
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    with open(LOG, "ab") as log:
        subprocess.Popen(
            [node_exe(), str(SHIM)],
            cwd=str(ROOT),
            stdout=log,
            stderr=log,
            stdin=subprocess.DEVNULL,
            creationflags=flags,
            close_fds=True,
        )
    for _ in range(20):
        if shim_running():
            return True, f"已启动（端口 {PORT}）"
        import time

        time.sleep(0.25)
    return False, "启动失败，看 state\\wanx-shim.log"


def stop_shim() -> tuple[bool, str]:
    pid = shim_pid()
    if pid is None:
        return True, "本来就没在跑"
    subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, timeout=10, creationflags=NO_WINDOW)
    import time

    for _ in range(12):
        if not shim_running():
            return True, "已停止"
        time.sleep(0.25)
    return False, "停止失败"


# ---- 两个插件开关 --------------------------------------------------------------

def image_studio_enabled() -> bool:
    return bool(_read_json(image_studio_config()).get("enabled"))


def set_image_studio(enabled: bool) -> bool:
    data = _read_json(image_studio_config())
    data["enabled"] = bool(enabled)
    _write_json(image_studio_config(), data)
    return bool(enabled)


def schedule_enabled() -> bool:
    return bool(_read_json(schedule_config()).get("enabled"))


def set_schedule(enabled: bool) -> bool:
    data = _read_json(schedule_config())
    data["enabled"] = bool(enabled)
    _write_json(schedule_config(), data)
    return bool(enabled)


def open_library() -> None:
    library_dir().mkdir(parents=True, exist_ok=True)
    os.startfile(str(library_dir()))


def open_image_config() -> None:
    path = image_studio_config()
    if not path.exists():
        _write_json(path, {"enabled": True})
    os.startfile(str(path))


def open_schedule_config() -> None:
    path = schedule_config()
    if path.exists():
        os.startfile(str(path))
    else:
        os.startfile(str(path.parent))


# ---- 生图引擎：通义万相（云） / 本地 SD -----------------------------------------

WANX_URL, WANX_MODEL = "http://127.0.0.1:17860", "wan2.7-image"
SD_URL, SD_MODEL = "http://127.0.0.1:7860", "sd-counterfeit-v2.5"
SD_DIR = Path(r"D:\sd-local")
SD_PY = SD_DIR / "venv" / "Scripts" / "python.exe"
SD_SERVER = ROOT / "tools" / "sd-local-server.py"
SD_LOG = ROOT / "state" / "sd-local.log"


def image_backend() -> str:
    base = str(_read_json(image_studio_config()).get("api", {}).get("baseUrl") or "")
    return "sd" if ":7860" in base else "wanx"


def set_image_backend(name: str) -> str:
    data = _read_json(image_studio_config())
    api = data.setdefault("api", {})
    if name == "sd":
        api["baseUrl"], api["model"], api["timeoutSec"] = SD_URL, SD_MODEL, 600
    else:
        api["baseUrl"], api["model"], api["timeoutSec"] = WANX_URL, WANX_MODEL, 300
    _write_json(image_studio_config(), data)
    return name


def _port_open(port: int) -> bool:
    import socket

    with socket.socket() as s:
        s.settimeout(0.6)
        return s.connect_ex(("127.0.0.1", port)) == 0


def sd_running() -> bool:
    return _port_open(7860)


def _pid_on_port(port: int) -> int | None:
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, errors="replace", timeout=8, creationflags=NO_WINDOW).stdout
    except Exception:
        return None
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 5 or "LISTENING" not in line:
            continue
        if parts[1].endswith(f":{port}"):
            try:
                return int(parts[-1])
            except ValueError:
                continue
    return None


def sd_health() -> tuple[bool, str]:
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(SD_URL + "/health", timeout=2) as response:
            status = json.load(response)
        if status.get("loaded") is True:
            return True, "本地 SD 已就绪"
        return False, str(status.get("error") or "模型尚未就绪")
    except (OSError, ValueError, AttributeError):
        return False, "无法确认 7860 端口的模型状态"


def start_sd() -> tuple[bool, str]:
    if sd_running():
        return sd_health()
    if not SD_SERVER.is_file():
        return False, f"找不到模型启动脚本 {SD_SERVER}"
    if not SD_PY.is_file():
        return False, "找不到 D:\\sd-local\\venv（依赖还没装好）"
    SD_LOG.parent.mkdir(parents=True, exist_ok=True)
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    with open(SD_LOG, "ab") as log:
        process = subprocess.Popen([str(SD_PY), str(SD_SERVER)], cwd=str(ROOT), stdout=log, stderr=log,
                         stdin=subprocess.DEVNULL, creationflags=flags, close_fds=True)
    import time

    for _ in range(180):
        if process.poll() is not None:
            return False, f"本地 SD 已退出，请查看 {SD_LOG}"
        if sd_running():
            return sd_health()
        time.sleep(1)
    return False, "启动超时，看 state\\sd-local.log"


def stop_sd() -> tuple[bool, str]:
    pid = _pid_on_port(7860)
    if pid is None:
        return True, "本地 SD 没在跑"
    subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, timeout=10, creationflags=NO_WINDOW)
    return True, "已停止本地 SD"


# ---- 情绪站 -------------------------------------------------------------------

STATION = ROOT / "tools" / "emotion-station.py"
PY_CANDIDATES = [
    Path(r"C:\Users\USER\AppData\Local\Programs\Python\Python312\pythonw.exe"),
    Path(r"C:\Users\USER\AppData\Local\Programs\Python\Python312\python.exe"),
]


def emotion_station_running() -> bool:
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "Get-Process python,pythonw -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*情绪站*' } | Select-Object -First 1 -ExpandProperty Id"],
            capture_output=True, text=True, timeout=8, creationflags=NO_WINDOW).stdout.strip()
        return bool(out)
    except Exception:
        return False


def open_emotion_station() -> tuple[bool, str]:
    if not STATION.is_file():
        return False, "找不到 tools\\emotion-station.py"
    if emotion_station_running():
        return True, "情绪站已经开着"
    exe = next((p for p in PY_CANDIDATES if p.is_file()), None)
    if exe is None:
        return False, "找不到 Python"
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.Popen([str(exe), str(STATION)], cwd=str(ROOT), stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     creationflags=flags, close_fds=True)
    return True, "情绪站已打开"

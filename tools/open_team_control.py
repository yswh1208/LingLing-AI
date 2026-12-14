"""Open the local administrator panel without exporting its access token."""
import json
from pathlib import Path
from urllib.parse import urlencode
import webbrowser


def panel_url(repo):
    repo = Path(repo)
    config = json.loads((repo / 'config.json').read_text(encoding='utf-8-sig'))
    token = config.get('consoleToken') or (repo / 'state/console-token').read_text(encoding='utf-8').strip()
    if not token:
        raise RuntimeError('请先启动零零，再打开角色指令中心。')
    port = int(config.get('consolePort') or 3100)
    return f'http://127.0.0.1:{port}/team-control?' + urlencode({'token': token})


if __name__ == '__main__':
    try:
        webbrowser.open(panel_url(Path(__file__).resolve().parents[1]))
    except Exception as exc:
        import tkinter.messagebox
        tkinter.messagebox.showerror('角色指令中心', str(exc))

"""Hide only this project's NapCat console windows; never close QQ or login UI."""
import ctypes
from ctypes import wintypes
import hashlib
from pathlib import Path
import time

ROOT = Path(__file__).resolve().parent.parent
SHELL = (ROOT.parent / 'napcat/installer/NapCat.52230.Shell').resolve()

def is_background_console(title, window_class):
    title = title.strip().strip('"').lower()
    targets = [str(SHELL / n).lower() for n in ('QQ.exe', 'NapCatWinBootMain.exe')]
    return window_class == 'ConsoleWindowClass' and any(title == p or title.startswith(p + ' ') for p in targets)

def main():
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    user = ctypes.WinDLL('user32', use_last_error=True)
    kernel.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
    kernel.CreateMutexW.restype = wintypes.HANDLE
    handle = kernel.CreateMutexW(None, False, 'Local\\NapCatConsoleGuard_' + hashlib.sha256(str(ROOT).lower().encode()).hexdigest()[:16])
    if not handle or ctypes.get_last_error() == 183:
        return
    user.IsWindowVisible.argtypes = [wintypes.HWND]
    user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    @callback_type
    def visit(hwnd, unused):
        if user.IsWindowVisible(hwnd):
            title, cls = ctypes.create_unicode_buffer(2048), ctypes.create_unicode_buffer(256)
            user.GetWindowTextW(hwnd, title, len(title))
            user.GetClassNameW(hwnd, cls, len(cls))
            if is_background_console(title.value, cls.value):
                user.ShowWindow(hwnd, 0)
        return True
    while True:
        user.EnumWindows(visit, 0)
        time.sleep(2)

if __name__ == '__main__':
    main()

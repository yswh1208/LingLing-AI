"""Local editor for the friend persona. Does not edit owner persona or permissions."""
from __future__ import annotations
import hashlib
import json
import os
from pathlib import Path
import re
import time

class FishPersonaStore:
    label = "大肥鱼"
    backup_prefix = "fish"
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.repo = self.root / 'work/qq-bridge-dsh015'
        config = json.loads((self.repo / 'config.json').read_text(encoding='utf-8-sig'))
        role = config.get('conversationProfiles', {}).get('friendRole', '')
        if not re.fullmatch(r'[A-Za-z0-9_-]+', role) or role == 'lingling':
            raise ValueError('找不到独立的大肥鱼人设，未打开其他人格文件')
        self.file = self.repo / 'roles' / (role + '.md')
        if self.file.is_symlink() or self.file.resolve().parent != (self.repo / 'roles').resolve():
            raise ValueError('人设文件位置异常，未打开编辑器')
        self.backups = self.root / 'work/companion-launcher/backup/fish-settings'

    def load(self):
        raw = self.file.read_bytes()
        return raw.decode('utf-8-sig').replace('\r\n', '\n').replace('\r', '\n'), hashlib.sha256(raw).hexdigest()

    def save(self, content, expected):
        content = content.replace('\r\n', '\n').replace('\r', '\n')
        if not content.strip():
            raise ValueError('提示词不能为空')
        if len(content.encode('utf-16-le')) // 2 > 12000:
            raise ValueError('提示词最多12000字，请精简后保存')
        raw = self.file.read_bytes()
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ValueError('人设刚被其他程序改过，请先点“重新读取”，避免覆盖新内容')
        self.backups.mkdir(parents=True, exist_ok=True)
        stamp = str(time.time_ns())
        backup = self.backups / (self.backup_prefix + '-' + stamp + '.md')
        backup.write_bytes(raw)
        tmp = self.file.with_name(self.file.name + '.' + stamp + '.tmp')
        tmp.write_text(content, encoding='utf-8', newline='')
        tmp.replace(self.file)
        return self.load()[1], backup

    def latest_backup(self):
        files = sorted(self.backups.glob(self.backup_prefix + '-*.md'))
        if not files:
            raise ValueError('还没有保存备份，保存一次后就会自动产生备份')
        return files[-1].read_text(encoding='utf-8-sig')

class XiaPersonaStore(FishPersonaStore):
    label = '夏以昼'
    backup_prefix = 'xia'
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.repo = self.root / 'work/qq-bridge-dsh015'
        self.file = self.repo / 'roles/xiayizhou.md'
        if not self.file.is_file() or self.file.is_symlink() or self.file.resolve().parent != (self.repo / 'roles').resolve():
            raise ValueError('找不到独立的夏以昼人设，未打开其他角色文件')
        self.backups = self.root / 'work/companion-launcher/backup/xia-settings'

class FishSettings:
    def __init__(self, parent, root, hidden=False, persona="dafeiyu"):
        import tkinter as tk
        from tkinter import ttk, messagebox
        from tkinter.scrolledtext import ScrolledText
        self.tk, self.messagebox = tk, messagebox
        self.store = XiaPersonaStore(root) if persona == "xiayizhou" else FishPersonaStore(root)
        self.label = self.store.label
        self.window = tk.Toplevel(parent) if parent else tk.Tk()
        if hidden:
            self.window.withdraw()
        self.window.title(self.label + '设置')
        self.window.geometry('920x720')
        self.window.minsize(720, 540)
        self.window.configure(bg='#f3f7fb')
        self.window.option_add('*Font', ('Microsoft YaHei UI', 10))
        header = tk.Frame(self.window, bg='#f3f7fb')
        header.pack(fill='x', padx=22, pady=(18, 10))
        tk.Label(header, text=self.label + '设置', bg='#f3f7fb', fg='#173b5b', font=('Microsoft YaHei UI', 22, 'bold')).pack(anchor='w')
        tk.Label(header, text=('仅影响联系人甲的夏以昼模式；保存后从下一次回复读取。' if persona == 'xiayizhou' else '仅用于其他QQ好友；你的主号仍使用零零。保存后从下一次回复开始读取。'), bg='#f3f7fb', fg='#53697c').pack(anchor='w', pady=(5, 0))
        self.tabs = ttk.Notebook(self.window)
        self.tabs.pack(fill='both', expand=True, padx=22, pady=8)
        page = tk.Frame(self.tabs, bg='white')
        self.tabs.add(page, text='人设提示词')
        tk.Label(page, text='直接修改下面全文：姓名、性格、喜好、口头禅、说话长短和示例都可以改。', bg='white', fg='#53697c', anchor='w').pack(fill='x', padx=12, pady=(12, 6))
        self.text = ScrolledText(page, wrap='word', undo=True, padx=12, pady=12, relief='flat', bg='#ffffff', fg='#253b4b', font=('Microsoft YaHei UI', 11))
        self.text.pack(fill='both', expand=True, padx=10, pady=(0, 10))
        self.memes = None
        if persona != 'xiayizhou':
            from fish_memes import FishMemeTab
            self.memes = FishMemeTab(self.tabs, root)
        location = tk.Frame(self.tabs, bg='white')
        self.tabs.add(location, text='记忆与图片位置')
        tk.Label(location, text='每个QQ分别保存自己的记忆、对话和图片；不会合并成同一份。', bg='white', fg='#253b4b', wraplength=760, justify='left').pack(anchor='w', padx=20, pady=(22, 14))
        self.folder_row(location, '长期记忆', self.store.repo / 'state/guest-memories')
        self.folder_row(location, '聊天及图片档案', self.store.repo / 'state/conversation-archive')
        self.folder_row(location, '人设备份', self.store.backups)
        if persona == 'xiayizhou':
            self.folder_row(location, '夏以昼专属相册', self.store.repo / 'state/assets/imported/xiayizhou')
        tk.Label(location, text='图片在对应 private-QQ号 文件夹的 media 目录中。人设编辑不会删除这些记录。\n这个窗口负责人物设定；管理账号和工具权限仍由原配置控制。', bg='white', fg='#53697c', wraplength=760, justify='left').pack(anchor='w', padx=20, pady=20)
        buttons = tk.Frame(self.window, bg='#f3f7fb')
        buttons.pack(fill='x', padx=22, pady=(5, 8))
        tk.Button(buttons, text='保存并应用', command=self.save, bg='#2475a8', fg='white', activebackground='#1e6089', bd=0, padx=20, pady=9).pack(side='left')
        for label, callback in [('重新读取', self.reload), ('恢复上次保存前的版本', self.restore)]:
            tk.Button(buttons, text=label, command=callback, bg='white', fg='#34546b', bd=0, padx=15, pady=9).pack(side='left', padx=(10, 0))
        self.status = tk.StringVar()
        tk.Label(self.window, textvariable=self.status, bg='#f3f7fb', fg='#42637b', anchor='w', wraplength=860).pack(fill='x', padx=22, pady=(0, 14))
        self.load()
        self.text.bind('<<Modified>>', self.modified)
        self.window.protocol('WM_DELETE_WINDOW', self.request_close)

    def folder_row(self, parent, label, folder):
        row = self.tk.Frame(parent, bg='white')
        row.pack(fill='x', padx=20, pady=10)
        self.tk.Label(row, text=label, bg='white', fg='#253b4b', width=18, anchor='w').pack(side='left')
        self.tk.Button(row, text='打开文件夹', command=lambda: self.open_folder(folder), padx=12).pack(side='left')

    def open_folder(self, folder):
        folder.mkdir(parents=True, exist_ok=True)
        os.startfile(str(folder))

    def load(self):
        content, self.digest = self.store.load()
        self.text.delete('1.0', 'end')
        self.text.insert('1.0', content)
        self.text.edit_reset()
        self.text.edit_modified(False)
        self.status.set('已读取' + self.label + '人设 · ' + str(len(content)) + '字')

    def modified(self, event=None):
        if self.text.edit_modified():
            self.status.set('有未保存的修改；点击“保存并应用”后生效')

    def save(self):
        try:
            content = self.text.get('1.0', 'end-1c')
            self.digest, backup = self.store.save(content, self.digest)
            self.text.edit_modified(False)
            self.status.set('已保存，下次回复读取新版人设；修改前版本已自动备份')
            return True
        except (OSError, ValueError, UnicodeError) as error:
            self.messagebox.showerror('没有保存', str(error), parent=self.window)
            return False

    def reload(self):
        if self.text.edit_modified() and not self.messagebox.askyesno('重新读取', '放弃当前未保存的修改，重新读取文件？', parent=self.window):
            return
        try:
            self.load()
        except (OSError, ValueError, UnicodeError) as error:
            self.messagebox.showerror('无法读取', str(error), parent=self.window)

    def restore(self):
        try:
            content = self.store.latest_backup()
            if self.text.edit_modified() and not self.messagebox.askyesno('恢复备份', '当前有未保存的修改，要用备份内容替换编辑框吗？', parent=self.window):
                return
            self.text.delete('1.0', 'end')
            self.text.insert('1.0', content)
            self.text.edit_modified(True)
            self.status.set('备份已载入编辑框，点击“保存并应用”后才会恢复')
        except (OSError, ValueError, UnicodeError) as error:
            self.messagebox.showinfo('备份', str(error), parent=self.window)

    def request_close(self):
        if self.text.edit_modified():
            result = self.messagebox.askyesnocancel('保存修改', '关闭前保存' + self.label + '人设的修改吗？', parent=self.window)
            if result is None or (result and not self.save()):
                return False
        self.window.destroy()
        return True

"""Presentation for the local launcher. Service actions remain in its controller."""
from __future__ import annotations

import datetime as dt
import os
from pathlib import Path
import tkinter as tk
from concurrent.futures import ThreadPoolExecutor

BG = "#F5F6FC"
INK = "#242940"
MUTED = "#7F859D"
PURPLE = "#7467ED"
GREEN = "#238B73"
AMBER = "#AE762B"
RED = "#BB5672"
SIDEBAR = "#171D35"
FONT = "Microsoft YaHei UI"
ROLE_STYLE = {
    "lingling": ("零", "#7566DA", "#F0ECFF", "陪伴日常"),
    "feiyu": ("鱼", "#328E96", "#E8F5F4", "灵感与闲聊"),
    "xiayizhou": ("夏", "#B18750", "#FAF0E2", "专属时光"),
}


def asset_dir():
    return Path(__file__).resolve().parent / "launcher_assets"


class Panel(tk.Canvas):
    """Rounded, responsive panel with ordinary accessible Tk controls inside."""
    def __init__(self, parent, color="white", radius=18, padding=18, **kwargs):
        super().__init__(parent, bg=parent.cget("bg"), width=1, height=1,
                         bd=0, highlightthickness=0, **kwargs)
        self.color, self.radius, self.padding = color, radius, padding
        self.inner = tk.Frame(self, bg=color)
        self.inner_id = self.create_window(padding, padding, window=self.inner, anchor="nw")
        self.inner.bind("<Configure>", self._resize_inner)
        self.bind("<Configure>", self._resize)
        self.after_idle(self._resize_inner)

    def _resize_inner(self, _event=None):
        required = self.inner.winfo_reqheight() + self.padding * 2
        if int(self.cget("height")) != required:
            self.configure(height=required)

    def _resize(self, event):
        self.itemconfigure(self.inner_id, width=max(1, event.width - 2 * self.padding))
        w, h, r = event.width, event.height, self.radius
        self.delete("surface")
        points = [r, 0, w-r, 0, w, 0, w, r, w, h-r, w, h, w-r, h,
                  r, h, 0, h, 0, h-r, 0, r, 0, 0]
        self.create_polygon(points, smooth=True, splinesteps=20, fill=self.color,
                            outline=self.color, tags="surface")
        self.tag_lower("surface")


def label(parent, text="", *, color=INK, size=10, bold=False, **kwargs):
    return tk.Label(parent, text=text, bg=parent.cget("bg"), fg=color,
                    font=(FONT, size, "bold" if bold else "normal"), **kwargs)


def button(parent, text, command, *, primary=False, dark=False, compact=False):
    normal = PURPLE if primary else "#252D4A" if dark else "#F0EEFB"
    hover = "#6558D7" if primary else "#303A5C" if dark else "#E6E2FA"
    result = tk.Button(parent, text=text, command=command, bd=0, relief="flat",
                       bg=normal, fg="white" if primary else "#D6DBF0" if dark else "#6658B9",
                       activebackground=hover, activeforeground="white" if primary or dark else "#5546A2",
                       disabledforeground="#D0CBEF", cursor="hand2",
                       padx=12 if compact else 18, pady=6 if compact else 10,
                       font=(FONT, 9 if compact else 10), takefocus=True)
    result.bind("<Enter>", lambda _e: result.configure(bg=hover) if str(result.cget("state")) != "disabled" else None)
    result.bind("<Leave>", lambda _e: result.configure(bg=normal))
    return result


def build(app):
    from team_accounts import ACCOUNTS
    window = app.window
    window.configure(bg=BG)
    window.geometry("1160x850")
    window.minsize(1080, 800)
    window.option_add("*Font", (FONT, 10))
    app._ui_images = []
    icon = asset_dir() / "lingling-launcher.ico"
    if icon.is_file():
        try:
            window.iconbitmap(str(icon))
        except tk.TclError:
            pass

    sidebar = tk.Frame(window, bg=SIDEBAR, width=198)
    sidebar.pack(side="left", fill="y")
    sidebar.pack_propagate(False)
    brand = tk.Frame(sidebar, bg=SIDEBAR)
    brand.pack(fill="x", padx=24, pady=(30, 0))
    try:
        from PIL import Image, ImageTk
        image = ImageTk.PhotoImage(Image.open(asset_dir() / "lingling-launcher-128.png").resize((44, 44), Image.Resampling.LANCZOS))
        app._ui_images.append(image)
        tk.Label(brand, image=image, bg=SIDEBAR).pack(anchor="w")
    except (ImportError, OSError):
        label(brand, "◈", color="#C7BEFF", size=28).pack(anchor="w")
    label(brand, "零零", color="white", size=24, bold=True).pack(anchor="w", pady=(12, 0))
    label(brand, "一键启动 · 三位伙伴", color="#929BBF", size=9).pack(anchor="w", pady=(4, 0))
    tk.Frame(sidebar, bg="#2A3250", height=1).pack(fill="x", padx=24, pady=25)
    selected = tk.Frame(sidebar, bg="#2A3152")
    selected.pack(fill="x", padx=14)
    tk.Frame(selected, bg="#A99AFF", width=3).pack(side="left", fill="y")
    title = label(selected, "◈   连接总览", color="#EAE6FF", size=10, bold=True, anchor="w")
    title.configure(bg="#2A3152")
    title.pack(fill="x", padx=15, pady=12)
    actions = tk.Frame(sidebar, bg=SIDEBAR)
    actions.pack(fill="x", padx=17, pady=(14, 0))
    import launcher_media as _media
    for text, action in [
        ("账号登录", app.open_qq_login),
        ("情绪站", _media.open_emotion_station),
        ("随手记录", lambda: os.startfile(str(Path.home() / "Desktop" / "随手记录"))),
        ("运行日志", lambda: os.startfile(str(app.controller.logs))),
    ]:
        button(actions, text, action, dark=True).pack(fill="x", pady=5)
    bottom = tk.Frame(sidebar, bg=SIDEBAR)
    bottom.pack(side="bottom", fill="x", padx=24, pady=24)
    app.sidebar_status = tk.StringVar(value="正在读取连接状态")
    label(bottom, color="#BCB3F5", size=9, textvariable=app.sidebar_status, anchor="w", wraplength=150).pack(fill="x")
    label(bottom, "关闭窗口后\n伙伴们仍在后台运行", color="#808BAC", size=9, justify="left").pack(anchor="w", pady=(10, 0))
    button(bottom, "收起窗口", window.iconify, dark=True, compact=True).pack(fill="x", pady=(14, 0))

    content=tk.Frame(window,bg=BG)
    content.pack(side='left',fill='both',expand=True)
    scroll=tk.Scrollbar(content,orient='vertical')
    canvas=tk.Canvas(content,bg=BG,bd=0,highlightthickness=0,yscrollcommand=scroll.set)
    scroll.configure(command=canvas.yview)
    scroll.pack(side='right',fill='y')
    canvas.pack(side='left',fill='both',expand=True)
    body = tk.Frame(canvas, bg=BG)
    body_id=canvas.create_window(28,22,window=body,anchor='nw')
    canvas.bind('<Configure>',lambda e:canvas.itemconfigure(body_id,width=max(1,e.width-56)))
    body.bind('<Configure>',lambda e:canvas.configure(scrollregion=(0,0,canvas.winfo_width(),body.winfo_reqheight()+38)))
    window.bind('<MouseWheel>',lambda e:canvas.yview_scroll(-int(e.delta/120),'units'))
    app.body_canvas=canvas
    heading = tk.Frame(body, bg=BG)
    heading.pack(fill="x", pady=(0, 14))
    label(heading, "连接总览", size=17, bold=True).pack(side="left")
    app.updated_at = tk.StringVar(value="等待首次检查")
    label(heading, color=MUTED, size=9, textvariable=app.updated_at).pack(side="right", pady=(8, 0))

    hero = Panel(body, color="#EDEAFF", padding=20)
    hero.pack(fill="x")
    hero_left = tk.Frame(hero.inner, bg="#EDEAFF")
    hero_left.pack(side="left", fill="both", expand=True)
    label(hero_left, "三位伙伴，一处相聚", color="#8274C4", size=9).pack(anchor="w")
    app.summary = tk.StringVar(value="正在看看大家的状态…")
    app.summary_label = label(hero_left, color="#51477D", size=19, bold=True,
                              textvariable=app.summary, anchor="w", justify="left", wraplength=610)
    app.summary_label.pack(anchor="w", pady=(7, 9))
    app.hero_detail = tk.StringVar(value="已有登录态会自动复用，不用重复扫码。")
    label(hero_left, color="#8B81AD", size=9, textvariable=app.hero_detail, anchor="w").pack(anchor="w")
    app.start_button = button(hero.inner, "重新连接", app.start, primary=True)
    app.start_button.pack(side="right", padx=(12, 0))

    section = tk.Frame(body, bg=BG)
    section.pack(fill="x", pady=(18, 10))
    label(section, "我的伙伴", size=12, bold=True).pack(side="left")
    app.online_count = tk.StringVar(value="— / 3 位已登录")
    label(section, color=MUTED, size=9, textvariable=app.online_count).pack(side="right")
    team = tk.Frame(body, bg=BG)
    team.pack(fill="x")
    team.grid_columnconfigure((0, 1, 2), weight=1, uniform="role")
    app.labels = {}
    app.account_labels, app.role_dots, app.role_badges = {}, {}, {}
    app.restart_buttons, app.pause_buttons = {}, {}
    for column, (role, meta) in enumerate(ACCOUNTS.items()):
        mark, accent, tint, _ = ROLE_STYLE[role]
        panel = Panel(team, padding=16)
        panel.grid(row=0, column=column, sticky="nsew", padx=(0, 10) if column < 2 else 0)
        top = tk.Frame(panel.inner, bg="white")
        top.pack(fill="x")
        avatar = tk.Canvas(top, width=40, height=40, bg="white", highlightthickness=0)
        avatar.pack(side="left")
        avatar.create_oval(0, 0, 39, 39, fill=tint, outline=tint)
        avatar.create_text(20, 20, text=mark, fill=accent, font=(FONT, 15, "bold"))
        names = tk.Frame(top, bg="white")
        names.pack(side="left", padx=(9, 0))
        label(names, meta["name"], size=12, bold=True).pack(anchor="w")
        label(names, meta["qq"], color=MUTED, size=8).pack(anchor="w", pady=(2, 0))
        status_row = tk.Frame(panel.inner, bg="white")
        status_row.pack(fill="x", pady=(16, 12))
        dot = label(status_row, "●", color="#C3C6D5", size=9)
        dot.pack(side="left", anchor="n", padx=(0, 5))
        status = label(status_row, "正在检查连接…", color=MUTED, size=9,
                       anchor="w", justify="left", wraplength=195)
        status.pack(side="left", fill="x", expand=True)
        app.account_labels[role], app.role_dots[role] = status, dot
        controls = tk.Frame(panel.inner, bg="white")
        controls.pack(fill="x")
        button(controls, "账号登录", lambda r=role: app.open_qq_login(role=r), compact=True).pack(side="left")
        action = app.open_fish_settings if role == "feiyu" else app.open_xia_settings if role == "xiayizhou" else lambda: app.open_notebook_dir("lingling")
        button(controls, "角色设置" if role != "lingling" else "查看记录", action, compact=True).pack(side="right")
        service_controls=tk.Frame(panel.inner,bg='white')
        service_controls.pack(fill='x',pady=(8,0))
        app.restart_buttons[role]=button(service_controls,'重启桥接',lambda r=role:app.control_account(r,'restart'),compact=True)
        app.restart_buttons[role].pack(side='left')
        app.pause_buttons[role]=button(service_controls,'暂停 AI',lambda r=role:app.control_account(r,'pause'),compact=True)
        app.pause_buttons[role].pack(side='right')

    # ---- 生图与日程 ----
    from tkinter import messagebox
    import launcher_media as media

    media_heading = tk.Frame(body, bg=BG)
    media_heading.pack(fill="x", pady=(18, 9))
    label(media_heading, "生图与日程", size=12, bold=True).pack(side="left")
    app.media_state = tk.StringVar(value="正在读取…")
    label(media_heading, color=MUTED, size=9, textvariable=app.media_state).pack(side="right")

    media_panel = Panel(body, padding=16)
    media_panel.pack(fill="x")
    label(media_panel.inner, "本地 SD 按需加载，启动模型后选择本地 SD 引擎并打开生图。通义万相使用适配层。",
          color=MUTED, size=8, anchor="w", justify="left", wraplength=760).pack(fill="x")

    media_buttons = tk.Frame(media_panel.inner, bg="white")
    media_buttons.pack(fill="x", pady=(10, 0))

    sd_job = None

    def check_sd_start():
        nonlocal sd_job
        if not sd_job.done():
            app.window.after(500, check_sd_start)
            return
        try:
            ok, message = sd_job.result()
        except Exception as exc:
            ok, message = False, str(exc)
        sd_job = None
        refresh_media()
        if not ok:
            messagebox.showerror("本地 SD", message)

    def start_local_sd():
        nonlocal sd_job
        if sd_job is not None:
            return
        app.media_sd_btn.configure(text="加载中…", state="disabled")
        pool = ThreadPoolExecutor(max_workers=1)
        sd_job = pool.submit(media.start_sd)
        pool.shutdown(wait=False)
        app.window.after(500, check_sd_start)

    def refresh_media():
        if sd_job is None:
            active = media.sd_running()
            ready = active and media.sd_health()[0]
            app.media_sd_btn.configure(
                text="SD 已就绪" if ready else ("SD 未就绪" if active else "启动本地 SD"),
                state="disabled" if ready else "normal",
            )
        running, image_on, sched_on = media.shim_running(), media.image_studio_enabled(), media.schedule_enabled()
        engine = media.image_backend()
        app.media_state.set(
            f"适配层{'运行中' if running else '未运行'} · 生图{'开' if image_on else '关'} · 日程{'开' if sched_on else '关'}"
            f" · {'本地SD' if engine == 'sd' else '通义万相'}")
        app.media_shim_btn.configure(text="停止适配层" if running else "启动适配层")
        app.media_image_btn.configure(text=f"生图：{'开' if image_on else '关'}")
        app.media_sched_btn.configure(text=f"日程：{'开' if sched_on else '关'}")
        app.media_engine_btn.configure(text=f"引擎：{'本地SD' if engine == 'sd' else '通义'}")

    def toggle_shim():
        ok, message = (media.stop_shim() if media.shim_running() else media.start_shim())
        refresh_media()
        if not ok:
            messagebox.showerror("生图适配层", message)

    def toggle_image():
        media.set_image_studio(not media.image_studio_enabled())
        refresh_media()

    def toggle_schedule():
        media.set_schedule(not media.schedule_enabled())
        refresh_media()

    def toggle_engine():
        if media.image_backend() == "sd":
            media.set_image_backend("wanx")
        else:
            media.set_image_backend("sd")
            start_local_sd()
        refresh_media()

    app.media_sd_btn = button(media_buttons, "启动本地 SD", start_local_sd, compact=True)
    app.media_sd_btn.pack(side="left", padx=(0, 8))
    app.media_shim_btn = button(media_buttons, "启动适配层", toggle_shim, compact=True)
    app.media_shim_btn.pack(side="left", padx=(0, 8))
    app.media_image_btn = button(media_buttons, "生图：开", toggle_image, compact=True)
    app.media_image_btn.pack(side="left", padx=(0, 8))
    app.media_engine_btn = button(media_buttons, "引擎：通义", toggle_engine, compact=True)
    app.media_engine_btn.pack(side="left", padx=(0, 8))
    app.media_sched_btn = button(media_buttons, "日程：开", toggle_schedule, compact=True)
    app.media_sched_btn.pack(side="left", padx=(0, 8))
    button(media_buttons, "素材库", media.open_library, compact=True).pack(side="left", padx=(0, 8))
    button(media_buttons, "生图配置", media.open_image_config, compact=True).pack(side="left", padx=(0, 8))
    button(media_buttons, "刷新", refresh_media, compact=True).pack(side="right")
    refresh_media()

    records_heading = tk.Frame(body, bg=BG)
    records_heading.pack(fill="x", pady=(18, 9))
    label(records_heading, "随手记录", size=12, bold=True).pack(side="left")
    label(records_heading, "聊天归档 · 学习笔记 · 随手记", color=MUTED, size=9).pack(side="right")
    records = Panel(body, padding=16)
    records.pack(fill="x")
    app.note_labels, app.note_stats = {}, {}
    for index, (role, meta) in enumerate(ACCOUNTS.items()):
        row = tk.Frame(records.inner, bg="white")
        row.pack(fill="x", pady=(0 if index == 0 else 10, 0))
        label(row, meta["name"], size=10, bold=True, width=7, anchor="w").pack(side="left", anchor="n")
        information = tk.Frame(row, bg="white")
        information.pack(side="left", fill="x", expand=True, padx=(8, 12))
        metrics = tk.Frame(information, bg="white")
        metrics.pack(fill="x")
        variables = {}
        for key, text in [("archiveFiles", "归档"), ("studyNoteFiles", "笔记"), ("scratchNoteFiles", "随手记")]:
            variables[key] = tk.StringVar(value=f"{text}  —")
            label(metrics, color="#61677F", size=9, textvariable=variables[key], width=15, anchor="w").pack(side="left")
        app.note_stats[role] = variables
        note = label(information, "正在读取记录状态…", color=MUTED, size=8,
                     anchor="w", justify="left", wraplength=565)
        note.pack(fill="x", pady=(2, 0))
        app.note_labels[role] = note
        button(row, "打开目录", lambda r=role: app.open_notebook_dir(r), compact=True).pack(side="right", anchor="n")

    log_header = tk.Frame(body, bg=BG)
    log_header.pack(fill="x", pady=(15, 7))
    label(log_header, "运行动态", size=11, bold=True).pack(side="left")
    app.extras_status = tk.StringVar(value="空间与提醒 · 检查中")
    label(log_header, color=MUTED, size=8, textvariable=app.extras_status).pack(side="right")
    app.history = tk.Text(body, height=3, bg="#ECEEF7", fg="#747A93", bd=0,
                          relief="flat", wrap="word", font=(FONT, 9), padx=14, pady=9,
                          selectbackground="#D7D0FF", highlightthickness=0)
    app.history.pack(fill="both", expand=True)
    app.history.insert("end", "正在检查三位伙伴的登录与聊天状态…\n")
    app.history.configure(state="disabled")
    footer = tk.Frame(body, bg=BG)
    footer.pack(fill="x", pady=(10, 0))
    label(footer, "仅登录过期的账号需要扫码，其他伙伴不会退出。", color=MUTED, size=8).pack(side="left")
    label(footer, "本机运行", color="#A19AB9", size=8).pack(side="right")
    if app.preview:
        app.hero_detail.set("界面预览 · 只读取状态，不启动或重启服务。")
    refresh_controls(app)


def refresh_controls(app):
    disabled=app.preview or app.busy
    rows=(app.controller.snapshot or {}).get('accounts',{})
    app.start_button.configure(state='disabled' if disabled else 'normal')
    for role,widget in app.restart_buttons.items():
        row=rows.get(role,{})
        widget.configure(state='disabled' if disabled or row.get('config_error') or row.get('identity_mismatch') else 'normal')
        app.pause_buttons[role].configure(text='恢复 AI' if row.get('paused') else '暂停 AI',
            state='disabled' if disabled or not isinstance(row.get('paused'),bool) else 'normal')


def render_status(app, value):
    """Render only confirmed controller state, including pauses and identity errors."""
    rows = value.get("accounts") or {}
    refresh_controls(app)
    online = sum(bool(row.get("qq_ok")) for row in rows.values())
    app.online_count.set(f"{online} / 3 位已登录")
    app.updated_at.set("最近检查  " + dt.datetime.now().strftime("%H:%M:%S"))
    app.sidebar_status.set(f"●  {online} 位伙伴已登录")
    app.extras_status.set("空间与提醒 · " + str(value.get("extras") or "等待连接"))
    for role, widget in app.account_labels.items():
        row = rows.get(role) or {}
        healthy = row.get("qq_ok") and row.get("chat_ok")
        paused = bool(row.get("paused"))
        color = AMBER if paused else GREEN if healthy else RED if row.get("identity_mismatch") else MUTED
        widget.configure(text=str(row.get("status") or "等待连接") + " · " + str(row.get("chat") or "检查中"), fg=color)
        app.role_dots[role].configure(fg=color)
        nb = row.get("notebook") or {}
        for key, title in [("archiveFiles", "归档"), ("studyNoteFiles", "笔记"), ("scratchNoteFiles", "随手记")]:
            app.note_stats[role][key].set(f"{title}  {nb.get(key, '—')}")
        if not nb or nb.get("enabled") is False:
            app.note_labels[role].configure(text="记录状态尚不可用" if not nb else "记录功能未启用", fg=MUTED)
            continue
        review, learn = row.get("review") or {}, row.get("learn") or {}
        parts = [f"待处理 {nb.get('pendingCount', 0)}"]
        if learn.get("cards") is not None:
            parts.append(f"今日学习 {learn['cards']} 卡")
        if nb.get("duplicateNoteFiles"):
            parts.append(f"重复笔记 {nb['duplicateNoteFiles']}")
        review_status = str(review.get("status") or "")
        if review_status == "prepared_blocked":
            parts.append("复盘已准备，未投递：" + str(review.get("blockedReason") or "停止发送")[:16])
        elif review_status:
            display = {"sent": "已发送", "prepared_for_agent": "待零零组织并分享", "prepared": "已准备", "missing": "尚未生成",
                       "uncertain": "待核对", "failed": "失败", "blocked": "暂停投递",
                       "not_due": "时间未到", "disabled": "未启用", "skipped": "本次跳过",
                       "running": "生成中", "ready": "已准备"}.get(review_status, "状态待核对")
            parts.append("复盘" + display)
        if nb.get("quotaBlocked"):
            parts.append("记录容量已达上限")
        if nb.get("lastError"):
            parts.append("记录异常：" + str(nb["lastError"])[:45])
        app.note_labels[role].configure(text=" · ".join(parts), fg=RED if nb.get("lastError") or nb.get("quotaBlocked") else MUTED)
    primary=rows.get('lingling') or {}
    if getattr(app,'active_action',None):
        return
    if value.get("all_ready"):
        app.summary.set("大家都在线，可以去聊天了")
        color = GREEN
    elif primary.get('qq_ok') and primary.get('chat_ok'):
        app.summary.set('零零 AI 已暂停回复' if primary.get('paused') else '零零已就绪，可以聊天了')
        app.hero_detail.set('其他伙伴的连接状态请看各自卡片。')
        color=AMBER if primary.get('paused') else GREEN
    elif value.get("paused") and value.get("qq_ok") and value.get("chat_ok"):
        app.summary.set("连接正常，AI 已暂停回复")
        color = AMBER
    elif value.get("qq_login_needed"):
        app.summary.set("有伙伴需要重新登录")
        color = AMBER
    elif value.get("qq_ok") and value.get("chat_ok"):
        app.summary.set("聊天已就绪，其他服务连接中")
        color = AMBER
    elif not app.busy:
        app.summary.set("还有伙伴未连接，试试重新连接")
        color = "#65578B"
    else:
        color = "#65578B"
    app.summary_label.configure(fg=color)

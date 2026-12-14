"""Presentation for the local launcher. Service actions remain in its controller."""
from __future__ import annotations

import datetime as dt
import os
from pathlib import Path
import tkinter as tk
from concurrent.futures import ThreadPoolExecutor

BG = "#F7F7F2"
INK = "#193A34"
MUTED = "#61756F"
ACCENT = "#176655"
GREEN = "#176655"
AMBER = "#AE762B"
RED = "#BB5672"
SIDEBAR = "#143D35"
FONT = "Microsoft YaHei UI"
ROLE_STYLE = {
    "lingling": ("零", "#15725B", "#DCF1E7", "陪伴日常"),
    "feiyu": ("鱼", "#A65A39", "#FBE9DE", "灵感与闲聊"),
    "xiayizhou": ("夏", "#54679B", "#E8ECFA", "专属时光"),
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
    normal = ACCENT if primary else "#143D35" if dark else "#EFF4F0"
    hover = "#104C40" if primary else "#27564B" if dark else "#DEEBE4"
    result = tk.Button(parent, text=text, command=command, bd=0, relief="flat",
                       bg=normal, fg="white" if primary else "#D1E6DD" if dark else "#285748",
                       activebackground=hover, activeforeground="white" if primary or dark else "#164D40",
                       disabledforeground="#98AAA3", cursor="hand2",
                       padx=8 if compact else 18, pady=6 if compact else 10,
                       font=(FONT, 9 if compact else 10), takefocus=True)
    result.bind("<Enter>", lambda _e: result.configure(bg=hover) if str(result.cget("state")) != "disabled" else None)
    result.bind("<Leave>", lambda _e: result.configure(bg=normal))
    return result


def speech_panel(app,body):
    from tkinter import ttk
    panel=Panel(body,padding=16)
    top=tk.Frame(panel.inner,bg="white")
    top.pack(fill="x")
    label(top,"零零的用词本",size=12,bold=True).pack(side="left")
    summary=tk.StringVar(value="正在读取本机记录")
    label(top,textvariable=summary,color=GREEN,size=9).pack(side="right")
    line=tk.StringVar()
    label(panel.inner,textvariable=line,size=9,color=MUTED,anchor="w",wraplength=660).pack(fill="x",pady=(6,10))
    video=tk.StringVar()
    label(panel.inner,textvariable=video,color=INK,size=9,anchor="w",justify="left",wraplength=620).pack(fill="x",pady=(0,9))
    frame=tk.Frame(panel.inner,bg="white")
    frame.pack(fill="x")
    style=ttk.Style()
    style.configure("Speech.Treeview",rowheight=27,font=(FONT,9),foreground=INK,background="white",fieldbackground="white")
    cols=["表达","意思","来源","今日使用","累计使用"]
    table=ttk.Treeview(frame,columns=cols,show="headings",height=6,style="Speech.Treeview",selectmode="browse")
    for col,width in zip(cols,(100,240,120,76,76)):
        table.heading(col,text=col,anchor="w")
        table.column(col,width=width,minwidth=55,stretch=col=="意思")
    scroll=ttk.Scrollbar(frame,orient="vertical",command=table.yview)
    table.configure(yscrollcommand=scroll.set)
    table.tag_configure("even",background="#F1F7F3")
    table.tag_configure("off",foreground=MUTED)
    table.tag_configure("review",foreground=AMBER)
    scroll.pack(side="right",fill="y")
    table.pack(side="left",fill="x",expand=True)
    def show_word(event):
        from tkinter import messagebox
        item=table.identify_row(event.y) if event.keysym!="Return" else table.focus()
        if not item:return
        word,meaning,origin,today,total=table.item(item,"values")
        messagebox.showinfo(str(word),f"{meaning}\n\n{origin}    ·    今日 {today}    ·    累计 {total}",parent=app.window)
    table.bind("<Double-Button-1>",show_word)
    table.bind("<Return>",show_word)
    label(panel.inner,"双击词条查看完整释义。统计主号私聊已发消息，同一条消息里每个词只计一次。不展示私聊自定义词义。",size=8,color=MUTED,anchor="w",wraplength=605).pack(fill="x",pady=(9,0))
    repo=app.controller.repo
    state=repo/"state"
    def update():
        import json
        now=dt.datetime.now(dt.timezone(dt.timedelta(hours=8)))
        today=now.date().isoformat()
        files=[repo/"config.json",state/"slang.json",state/"lingling-speech.json",state/"leisure/learn"/("scroll-"+today+".json")]
        signature=(today,*(p.stat().st_mtime_ns if p.exists() else 0 for p in files))
        if signature==getattr(panel,"signature",None):return
        def read(p,fallback):
            return json.loads(p.read_text("utf-8-sig")) if p.exists() else fallback
        enabled=read(files[0],{}).get("slang",{}).get("enabled",False)
        feed=read(files[3],{})
        text=f"B 站   筛选 {len(feed.get('browse',[]))}/150    学习 {len(feed.get('watched',[]))}/60    核实画面 {feed.get('visual',0)}/12    模型估算 ¥{feed.get('spent',0)/1e6:.3f}    预留 ¥{feed.get('held',0)/1e6:.3f}    上限 ¥1"
        if feed.get("favorites"):text+="\n精选  "+"  ·  ".join(str(v.get("title",""))[:20] for v in feed["favorites"][:3])
        video.set(text)
        entries=read(files[1],[])
        words=read(files[2],{}).get("words",{})
        def day_count(r):return r.get("today",0) if r.get("day")==today else 0
        rows=[]
        waiting=[]
        for entry in entries:
            word=entry.get("content")
            if not word:continue
            if entry.get("status")=="candidate" and entry.get("source")=="bili":
                waiting.append((word,entry.get("meaning") or "尚未核实，暂不使用","待确认","—","—"))
            if entry.get("status")!="confirmed":continue
            r=words.get(word,{})
            bili=entry.get("source")=="bili"
            origin=f"B站 · {r.get('videos',0)} 个视频" if bili else "手动" if entry.get("source")=="manual" else "群聊"
            if r.get("muted"):origin="已停用"
            elif bili and (r.get("videos",0)<3 or now.timestamp()*1000-max(r.get("last",0),r.get("videoAt",0))>30*86400000):origin="近期少见"
            rows.append((word,entry.get("meaning",""),origin,day_count(r),r.get("uses",0)))
        rows.sort(key=lambda row:(row[3],row[4],words.get(row[0],{}).get("videos",0)),reverse=True)
        offset=table.yview()[0]
        table.delete(*table.get_children())
        for i,row in enumerate(waiting+rows):
            table.insert("","end",values=row,tags=("review" if row[2]=="待确认" else "off" if row[2]=="已停用" else "even" if i%2==0 else "odd",))
        table.yview_moveto(offset)
        summary.set(("学习已开启" if enabled else "学习已关闭")+f"   ·   已收录 {len(rows)} 词   ·   今日用过 {sum(day_count(r) for r in words.values())} 次")
        new=[word for word,r in words.items() if r.get("imported") and dt.datetime.fromtimestamp(r["imported"]/1000,now.tzinfo).date()==now.date() and any(row[0]==word for row in rows)]
        pending=sum(e.get("status")=="candidate" for e in entries)
        taught=sum(bool(r.get("taught")) for r in words.values())
        line.set(f"今日新收录 {len(new)} 词"+("，包括 "+"、".join(new[:4]) if new else "")+f"    ·    私聊教过 {taught} 词    ·    待确认 {pending} 词")
        panel.signature=signature
    def refresh():
        try:update()
        except (ValueError,KeyError,TypeError,AttributeError,OSError):summary.set("读取暂时失败，下次自动重试")
    app.refresh_speech=refresh
    refresh()
    return panel

def build(app):
    from team_accounts import ACCOUNTS
    window = app.window
    window.configure(bg=BG)
    window.geometry(f"{min(1190,window.winfo_screenwidth()-32)}x{min(800,window.winfo_screenheight()-90)}")
    window.minsize(920, 570)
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
    brand = tk.Canvas(sidebar, height=99, bg=SIDEBAR, highlightthickness=0)
    brand.pack(fill="x",pady=(12,0))
    for x in (24,42):
        brand.create_oval(x,23,x+28,51,outline="#BFEDD0",width=3)
    brand.create_text(83,36,anchor="w",text="零零",fill="white",font=(FONT,17,"bold"))
    brand.create_text(24,76,anchor="w",text="L I N G L I N G    /    00",fill="#9FC9B7",font=("Segoe UI",9,"bold"))
    nav=tk.Frame(sidebar,bg=SIDEBAR)
    nav.pack(fill="x",padx=13)
    divider=tk.Frame(sidebar,bg="#386055",height=1)
    divider.pack(fill="x",padx=22,pady=15)
    import launcher_media as _media
    from tkinter import messagebox
    base=Path.home()/"Desktop/软件/QQbot"
    def launch(target):
        try:
            if app.preview:return
            if callable(target):target()
            else:os.startfile(str(target))
        except Exception as exc:
            messagebox.showerror("无法打开",str(exc),parent=window)
    for text, action in [("账号登录",app.open_qq_login),("情绪站",_media.open_emotion_station),
                         ("角色指令中心",base/"角色指令中心.lnk")]:
        button(sidebar,text,lambda a=action:launch(a),dark=True,compact=True).pack(fill="x",padx=14,pady=1)
    bottom=tk.Frame(sidebar,bg=SIDEBAR)
    bottom.pack(side="bottom",fill="x",padx=18,pady=16)
    app.sidebar_status=tk.StringVar(value="正在检查连接")
    label(bottom,color="#B6E2CC",size=9,textvariable=app.sidebar_status).pack(anchor="w")
    label(bottom,"关闭窗口后服务继续运行",color="#A4C3B9",size=8).pack(anchor="w",pady=5)
    button(bottom,"收起窗口",window.iconify,dark=True,compact=True).pack(fill="x")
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
    page_title=tk.StringVar()
    label(heading,textvariable=page_title,size=18,bold=True).pack(side="left")
    def check():
        app.poll(once=True)
        refresh_media()
    button(heading,"刷新  F5",check,compact=True).pack(side="right",padx=(14,0))
    window.bind("<F5>",lambda e:check())
    app.updated_at = tk.StringVar(value="等待首次检查")
    label(heading, color=MUTED, size=9, textvariable=app.updated_at).pack(side="right", pady=(8, 0))

    hero = Panel(body, color="#DDEFE5", padding=20)
    hero.pack(fill="x")
    hero_left = tk.Frame(hero.inner, bg="#DDEFE5")

    label(hero_left, "今日连接   /   "+dt.datetime.now().strftime("%m 月 %d 日")+"", color="#356A58", size=9).pack(anchor="w")
    app.summary = tk.StringVar(value="正在看看大家的状态…")
    app.summary_label = label(hero_left, color="#133E34", size=17, bold=True,
                              textvariable=app.summary, anchor="w", justify="left", wraplength=405)
    app.summary_label.pack(anchor="w", pady=(7, 9))
    app.hero_detail = tk.StringVar(value="已有登录态会自动复用，不用重复扫码。")
    label(hero_left, color="#40685C", size=9, textvariable=app.hero_detail, anchor="w").pack(anchor="w")
    app.start_button = button(hero.inner, "重新连接", app.start, primary=True)
    app.start_button.pack(side="right", padx=(12, 0))
    hero_left.pack(side="left", fill="both", expand=True)
    art=tk.Canvas(hero.inner,width=164,height=80,bg="#DDEFE5",highlightthickness=0)
    art.create_oval(90,5,132,47,fill="#F4C18C",outline="")
    for shade,points in [
        ("#A3D5BC",[0,68,46,15,98,59,130,33,164,60,164,80,0,80]),
        ("#64AB91",[0,56,26,42,108,85,164,42,164,80,0,80]),
        ("#347964",[0,72,50,73,132,46,164,70,164,80,0,80])]:
        art.create_polygon(points,fill=shade,smooth=True,splinesteps=32)
    for x,y in [(48,14),(63,21),(30,24)]:
        art.create_line(x,y,x+4,y+3,x+9,y-1,fill="#396F60",width=2)
    def fit_hero(e):
        if e.width>755 and not art.winfo_manager():art.pack(side="right",padx=16)
        elif e.width<=755 and art.winfo_manager():art.pack_forget()
    hero.inner.bind("<Configure>",fit_hero,add="+")
    quick=tk.Frame(body,bg=BG)
    quick.pack(fill="x",pady=(14,0))
    phone=base/"零零手机端"
    for n,(title,hint,dest) in enumerate([
        ("桌面聊天","打开零零专属窗口",phone/"零零 · 桌面窗口.lnk"),
        ("手机协作","配对手机与电脑",phone/"零零 · 手机协作.lnk"),
        ("随手记录","浏览本地记录",Path.home()/"Desktop/随手记录")]):
        quick.columnconfigure(n,weight=1,uniform="link")
        card=Panel(quick,padding=14)
        card.grid(row=0,column=n,sticky="ew",padx=(0,10 if n<2 else 0))
        label(card.inner,"↗",color=ACCENT,size=14).pack(side="right")
        label(card.inner,title,bold=True,size=11).pack(anchor="w")
        label(card.inner,hint,color=MUTED,size=9).pack(anchor="w",pady=(3,0))
        card.configure(takefocus=True)
        for widget in [card,card.inner,*card.inner.winfo_children()]:
            widget.configure(cursor="hand2")
            widget.bind("<Button-1>",lambda e,d=dest:launch(d))
            widget.bind("<Return>",lambda e,d=dest:launch(d))
        card.bind("<Enter>",lambda e,c=card:c.itemconfigure("surface",outline="#8AC6AD"))
        card.bind("<Leave>",lambda e,c=card:c.itemconfigure("surface",outline="white"))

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
        label(names, ROLE_STYLE[role][3]+"  ·  "+meta["qq"][-4:], color=MUTED, size=8).pack(anchor="w", pady=(2, 0))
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
    app.media_shim_btn = button(media_buttons, "启动适配层", toggle_shim, compact=True)
    app.media_image_btn = button(media_buttons, "生图：开", toggle_image, compact=True)
    app.media_engine_btn = button(media_buttons, "引擎：通义", toggle_engine, compact=True)
    app.media_sched_btn = button(media_buttons, "日程：开", toggle_schedule, compact=True)
    for n,w in enumerate([app.media_sd_btn,app.media_shim_btn,app.media_image_btn,app.media_engine_btn,
                          app.media_sched_btn,button(media_buttons,"素材库",media.open_library,compact=True),
                          button(media_buttons,"生图配置",media.open_image_config,compact=True),button(media_buttons,"刷新",refresh_media,compact=True)]):
        media_buttons.columnconfigure(n%4,weight=1,uniform="media")
        w.grid(row=n//4,column=n%4,sticky="ew",padx=4,pady=5)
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
    app.history = tk.Text(body, height=16, bg="#FFFFFF", fg="#37554E", bd=0,
                          relief="flat", wrap="word", font=(FONT, 9), padx=14, pady=9,
                          selectbackground="#D7D0FF", highlightthickness=0)
    app.history.pack(fill="both", expand=True)
    app.history.insert("end", "正在检查三位伙伴的登录与聊天状态…\n")
    app.history.configure(state="disabled")
    footer = tk.Frame(body, bg=BG)
    footer.pack(fill="x", pady=(10, 0))
    label(footer, "仅登录过期的账号需要扫码，其他伙伴不会退出。", color=MUTED, size=8).pack(side="left")
    label(footer, "本机运行", color="#A19AB9", size=8).pack(side="right")
    tools=tk.Frame(body,bg=BG)
    button(tools,"打开日志目录",lambda:launch(app.controller.logs),compact=True).pack(side="left")
    button(tools,"手机插件与说明",lambda:launch(phone),compact=True).pack(side="left",padx=8)
    def copy_status():
        rows=(app.controller.snapshot or {}).get("accounts",{})
        report=[app.updated_at.get()]
        for role,meta in ACCOUNTS.items():
            r=rows.get(role,{})
            report.append(meta["name"]+"  "+"  ".join(k+"="+str(r.get(k,"未知")) for k in ("qq_ok","chat_ok","paused","identity_mismatch","config_error") if isinstance(r.get(k),(bool,type(None)))))
        window.clipboard_clear()
        window.clipboard_append("\\n".join(report))
        copy_btn.configure(text="已复制状态")
        window.after(1800,lambda:copy_btn.configure(text="复制诊断摘要"))
    copy_btn=button(tools,"复制诊断摘要",copy_status,compact=True)
    copy_btn.pack(side="right")
    speech=speech_panel(app,body)
    pages={"连接总览":[hero,quick,section,team,footer],"记录与学习":[speech,records_heading,records],
           "生图与日程":[media_heading,media_panel],"运行诊断":[log_header,app.history,tools]}
    opts={w:w.pack_info() for widgets in pages.values() for w in widgets if w.winfo_manager()}
    opts[speech]={"fill":"x"}
    opts[tools]={"fill":"x","pady":12}
    tabs={}
    def switch(name):
        for w in opts:w.pack_forget()
        for w in pages[name]:w.pack(**opts[w])
        for key,b in tabs.items():
            b.configure(bg="#326655" if key==name else SIDEBAR,fg="white" if key==name else "#C7DED4")
        if name=="记录与学习":app.refresh_speech()
        page_title.set(name)
        canvas.yview_moveto(0)
    for n,name in enumerate(pages,1):
        b=button(nav,f"0{n}     {name}",lambda k=name:switch(k),dark=True)
        b.configure(anchor="w")
        b.unbind("<Enter>")
        b.unbind("<Leave>")
        b.pack(fill="x",pady=2)
        tabs[name]=b
        window.bind(f"<Control-Key-{n}>",lambda e,k=name:switch(k))
    app.switch_page=switch
    switch("连接总览")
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
    if hasattr(app,"refresh_speech"):app.refresh_speech()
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
    app.hero_detail.set("界面预览 · 不启动服务" if app.preview else "每 5 秒检查一次连接，关闭窗口后服务继续运行。")
    if primary.get("identity_mismatch") or primary.get("config_error"):
        app.summary.set("零零的账号配置需要核对")
        app.hero_detail.set("请先核对登录账号和角色绑定，再重新连接。")
        color=RED
    elif primary.get("paused"):
        app.summary.set("零零已暂停回复")
        app.hero_detail.set("点零零卡片里的「恢复 AI」继续回复。")
        color=AMBER
    elif value.get("all_ready") and not any(r.get("paused") for r in rows.values()):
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
        color = "#275749"
    else:
        color = "#275749"
    app.summary_label.configure(fg=color)

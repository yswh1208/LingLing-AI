from __future__ import annotations
import hashlib,io,json,time
from pathlib import Path
from PIL import Image

class FishMemeStore:
 def __init__(self,root):
  self.root=Path(root).resolve();self.repo=self.root/'work/qq-bridge-dsh015';self.base=self.repo/'assets/dafeiyu-memes';self.catalog=self.base/'catalog.json';self.config=self.repo/'state/fish-meme-settings.json';self.backups=self.root/'work/companion-launcher/backup/fish-settings'
 def settings(self):
  d={'enabled':True,'minIntervalMs':90000,'maxPerHour':6,'disabledIds':[],'disabledCategories':['color'],'notes':{}}
  if self.config.exists():d.update(json.loads(self.config.read_text(encoding='utf-8-sig')))
  return d
 def write_json(self,file,data):
  file.parent.mkdir(parents=True,exist_ok=True)
  if file.exists():
   self.backups.mkdir(parents=True,exist_ok=True);(self.backups/(file.stem+'-'+str(time.time_ns())+'.json')).write_bytes(file.read_bytes())
  tmp=file.with_name(file.name+'.'+str(time.time_ns())+'.tmp');tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8',newline='');tmp.replace(file)
 def entries(self):
  if not self.catalog.exists():return []
  data=json.loads(self.catalog.read_text(encoding='utf-8-sig'));seen=set();out=[]
  for e in data.get('entries',[]):
   if e.get('id') and e['id'] not in seen:seen.add(e['id']);out.append(e)
  return out
 def configure(self,enabled,seconds,hour):
  seconds=int(seconds);hour=int(hour)
  if not 10<=seconds<=3600 or not 1<=hour<=60:raise ValueError('间隔范围10~3600秒，每小时上限1~60张')
  d=self.settings();d.update(enabled=bool(enabled),minIntervalMs=seconds*1000,maxPerHour=hour);self.write_json(self.config,d)
 def note(self,id,text):
  if id not in {e['id'] for e in self.entries()}:raise ValueError('找不到这张表情')
  d=self.settings();d.setdefault('notes',{})[id]=str(text).strip()[:300];self.write_json(self.config,d)
 def toggle(self,id):
  entry=next(e for e in self.entries() if e['id']==id);d=self.settings();disabled=set(d.get('disabledIds',[]));categories=d.get('disabledCategories',[])
  if id in disabled or entry.get('category') in categories:
   disabled.discard(id);d['disabledCategories']=[c for c in categories if c!=entry.get('category')]
  else:disabled.add(id)
  d['disabledIds']=sorted(disabled);self.write_json(self.config,d)
 def image_path(self,entry):
  file=self.base/entry['file']
  if file.is_symlink() or file.resolve().parent!=self.base.resolve():raise ValueError('图片路径异常')
  data=file.read_bytes()
  if len(data)>4194304 or hashlib.sha256(data).hexdigest()!=entry['sha256']:raise ValueError('图片校验失败')
  return file
 def add(self,file):
  file=Path(file)
  if file.stat().st_size>4194304:raise ValueError('单张表情最多4MB')
  data=file.read_bytes()
  with Image.open(io.BytesIO(data)) as image:
   if image.width*image.height>16000000:raise ValueError('图片像素过大')
   format=image.format;image.verify()
  ext={'PNG':'png','JPEG':'jpg','GIF':'gif','WEBP':'webp'}.get(format)
  if not ext:raise ValueError('仅支持PNG、JPG、GIF和WebP')
  sha=hashlib.sha256(data).hexdigest();id='fish-'+sha[:20];entries=self.entries()
  if id in {e['id'] for e in entries}:return False
  if len(entries)>=400:raise ValueError('图库已达400张上限')
  self.base.mkdir(parents=True,exist_ok=True);name=sha+'.'+ext;(self.base/name).write_bytes(data)
  with Image.open(io.BytesIO(data)) as original:preview=original.convert('RGBA');preview.thumbnail((640,640))
  p=io.BytesIO();preview.save(p,format='PNG');pbytes=p.getvalue();psha=hashlib.sha256(pbytes).hexdigest();pname=psha+'.png';(self.base/pname).write_bytes(pbytes)
  entries.append({'id':id,'file':name,'sha256':sha,'preview':pname,'previewSha256':psha,'caption':'自定义表情','category':'custom','tags':['自定义'],'usage':'根据实际画面和备注选择'})
  self.write_json(self.catalog,{'version':1,'source':'public pack and owner-selected imports','entries':entries});return True

class FishMemeTab:
 def __init__(self,notebook,root):
  import tkinter as tk
  from tkinter import ttk,messagebox,filedialog
  self.tk=tk;self.messagebox=messagebox;self.filedialog=filedialog;self.store=FishMemeStore(root)
  self.frame=ttk.Frame(notebook);notebook.add(self.frame,text='表情包管理')
  self.enabled=tk.BooleanVar();self.seconds=tk.StringVar();self.hour=tk.StringVar();self.note_var=tk.StringVar();self.info=tk.StringVar()
  top=ttk.Frame(self.frame);top.pack(fill='x',padx=14,pady=12)
  ttk.Checkbutton(top,text='允许大肥鱼发表情',variable=self.enabled).pack(side='left')
  ttk.Label(top,text='最短间隔（秒）').pack(side='left',padx=(20,4));ttk.Spinbox(top,from_=10,to=3600,width=6,textvariable=self.seconds).pack(side='left')
  ttk.Label(top,text='每小时最多').pack(side='left',padx=(16,4));ttk.Spinbox(top,from_=1,to=60,width=5,textvariable=self.hour).pack(side='left')
  ttk.Button(top,text='应用频率',command=self.apply).pack(side='left',padx=12)
  ttk.Label(self.frame,text='这里是大肥鱼对其他好友可用的公共图库；私人聊天收到的图片仍保存在各自档案中。',wraplength=800).pack(fill='x',padx=14,pady=(0,8))
  body=ttk.Frame(self.frame);body.pack(fill='both',expand=True,padx=14)
  self.tree=ttk.Treeview(body,columns=('category','enabled','note'),show='headings',selectmode='browse',height=12)
  for col,title,width in [('category','分类',90),('enabled','使用',55),('note','含义 / 使用场景',420)]:self.tree.heading(col,text=title);self.tree.column(col,width=width)
  self.tree.pack(side='left',fill='both',expand=True);scroll=ttk.Scrollbar(body,orient='vertical',command=self.tree.yview);scroll.pack(side='left',fill='y');self.tree.configure(yscrollcommand=scroll.set)
  self.preview=ttk.Label(body,text='选一张查看图片',width=25,anchor='center');self.preview.pack(side='left',fill='y',padx=10)
  self.tree.bind('<<TreeviewSelect>>',self.select)
  edit=ttk.Frame(self.frame);edit.pack(fill='x',padx=14,pady=10)
  ttk.Label(edit,text='含义备注').pack(side='left');ttk.Entry(edit,textvariable=self.note_var).pack(side='left',fill='x',expand=True,padx=8);ttk.Button(edit,text='保存备注',command=self.save_note).pack(side='left')
  actions=ttk.Frame(self.frame);actions.pack(fill='x',padx=14,pady=(0,8))
  for label,callback in [('导入图片',self.add),('启用 / 停用选中',self.toggle),('刷新图库',self.refresh)]:ttk.Button(actions,text=label,command=callback).pack(side='left',padx=(0,10))
  ttk.Label(self.frame,textvariable=self.info,wraplength=800).pack(fill='x',padx=14,pady=(0,12));self.refresh()
 def refresh(self):
  d=self.store.settings();self.enabled.set(d['enabled']);self.seconds.set(str(d['minIntervalMs']//1000));self.hour.set(str(d['maxPerHour']));self.items={e['id']:e for e in self.store.entries()}
  self.tree.delete(*self.tree.get_children())
  for id,e in self.items.items():
   enabled=id not in d.get('disabledIds',[]) and e.get('category') not in d.get('disabledCategories',[])
   self.tree.insert('', 'end',iid=id,values=(e.get('category',''), '启用' if enabled else '停用',d.get('notes',{}).get(id,e.get('caption',''))))
  self.info.set('图库共 '+str(len(self.items))+' 张；按语境选图，每轮最多一张。设置保存后下次回复读取。')
 def selected(self):
  ids=self.tree.selection()
  if not ids:raise ValueError('请先选一张表情')
  return ids[0]
 def select(self,event=None):
  try:
   from PIL import Image,ImageTk
   id=self.selected();e=self.items[id];self.note_var.set(self.store.settings().get('notes',{}).get(id,e.get('caption','')))
   with Image.open(self.store.image_path(e)) as image:preview=image.convert('RGBA');preview.thumbnail((210,240))
   self.photo=ImageTk.PhotoImage(preview);self.preview.configure(image=self.photo,text='')
  except (OSError,ValueError,KeyError,SyntaxError):self.preview.configure(image='',text='图片暂时无法预览')
 def invoke(self,callback):
  try:callback();self.refresh()
  except (OSError,ValueError,KeyError) as e:self.messagebox.showerror('没有应用',str(e),parent=self.frame)
 def apply(self):self.invoke(lambda:self.store.configure(self.enabled.get(),self.seconds.get(),self.hour.get()))
 def save_note(self):self.invoke(lambda:self.store.note(self.selected(),self.note_var.get()))
 def toggle(self):self.invoke(lambda:self.store.toggle(self.selected()))
 def add(self):
  files=self.filedialog.askopenfilenames(parent=self.frame,title='选择加入大肥鱼公共图库的图片',filetypes=[('图片','*.png *.jpg *.jpeg *.gif *.webp')])
  if not files:return
  def import_all():
   for file in files:self.store.add(file)
  self.invoke(import_all)

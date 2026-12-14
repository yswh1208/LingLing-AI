"""Build private offline setup files. No keys, chat history, LAN listeners, or uploads."""
from pathlib import Path
import html, io, json, tarfile, hashlib
import qrcode
import zxingcpp
from PIL import Image

root=Path(__file__).resolve().parents[1]
src=root/'mobile/lingling-go'
dest=Path.home()/'Desktop'/'零零手机端'
dest.mkdir(parents=True,exist_ok=True)
role=(src/'role.txt').read_text('utf8').strip()
assert len(role)<=800
assert (root/'src/mobile-link.js').read_bytes()==(src/'mobile-link.js').read_bytes()
def build_qr(text,name):
    qr=qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,box_size=9,border=5)
    qr.add_data(text.encode('utf8'),optimize=0)
    qr.make(fit=True)
    img=qr.make_image(fill_color='#18293b',back_color='white').convert('RGB')
    img.save(dest/name)
    assert zxingcpp.read_barcode(Image.open(dest/name)).text==text
    print('QR verified',name,img.size)
build_qr(role,'零零设定.png')
(dest/'零零设定.txt').write_text(role,'utf8')
meta=json.loads((src/'package.json').read_text('utf8'))
pkg=dest/(meta['name']+'-'+meta['version']+'.tgz')
files=['package.json',*meta['files']]
with tarfile.open(pkg,'w:gz',format=tarfile.USTAR_FORMAT) as archive:
    for file in files:
        data=(src/file).read_bytes()
        entry=tarfile.TarInfo('package/'+file)
        entry.size=len(data)
        entry.mode=0o644
        archive.addfile(entry,io.BytesIO(data))
with tarfile.open(pkg,'r:gz') as archive:
    assert archive.getnames()==['package/'+f for f in files]
    for file in files:assert archive.extractfile('package/'+file).read()==(src/file).read_bytes()
print('verified package',pkg.name,pkg.stat().st_size,hashlib.sha256(pkg.read_bytes()).hexdigest())
page="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>零零 · 手机设置</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f8f5ef;color:#202e3b;font:16px/1.75 "Microsoft YaHei",sans-serif}main{max-width:1080px;margin:4vh auto;padding:24px}h1,h2{line-height:1.4;margin:0 0 12px}h1{font-size:32px}h2{font-size:20px;margin-top:20px}p{margin:8px 0}article{background:white;padding:24px;border-radius:22px;display:grid;grid-template-columns:1fr 1fr;gap:28px;align-items:center}img{width:100%;display:block}button,a{font:inherit;color:#006759}button{border:0;border-radius:12px;padding:10px 22px;background:#006759;color:white;cursor:pointer}textarea{width:100%;border:1px solid #ccd5cd;border-radius:10px;padding:14px;font:inherit;resize:vertical}small{color:#556563}b{color:#006759}section{padding:10px 24px}summary{cursor:pointer}code{font:inherit;background:#e5f1ec;padding:2px 6px;border-radius:5px}@media(max-width:760px){article{display:block;padding:14px}main{padding:10px;margin:12px auto}h1{font-size:26px}section{padding:12px}}</style>
<main><article><div><img src="零零设定.png" alt="只包含零零人设的文本二维码"><small>用手机扫码复制文字。没有链接、密钥或私聊记录。</small></div>
<div><small>DSH Go　/　安卓本机引擎</small><h1>让零零住进伙伴小屋</h1>
<p>手机端直接聊天和按需看屏，都可以先在本机完成。电脑端的 QQ 仍然照常使用。</p>
<h2>1　切到本机</h2><p>在 DSH Go 对话列表底部选择<b>本机</b>。顶部切换模式，进入<b>伙伴小屋</b>。在菜单的「对话方式」选<b>完整</b>。</p>
<h2>2　放入设定</h2><p>先备份小屋原有设定。打开「她的设定」，名字填<b>零零</b>，粘贴扫码复制的人设，保存。也可在 QQ 私聊发「手机零零设定」索取。</p>
<h2>3　试试两件事</h2><p>先问「零零，你平时在哪家店上班？」再打开计算器，告诉她「看看当前页面，帮我算 17×23，停在结果页」。结果应为 391。只在手机提示时确认必要操作。</p></div></article>
<section><h2>在手机和 QQ 之间接着聊</h2>
<p>发给 QQ 零零 <code>零零接力</code> 取书签，或 <code>零零接力 看视频</code> 取近期字幕笔记。也可指定一句 <code>零零接力 讲题 卡在闭环分母为什么要相加</code>。</p>
<p>复制返回的整行到小屋。也可以自己打开和零零的 QQ 私聊，让小屋里的她只读屏幕上那条接力。回程时说 <code>带回QQ，只说我弄懂了闭环分母</code>，自己核对后再把那一行发给 QQ 零零。接力条按北京时间保留七个自然日的可识别期。</p>
<p>接力条是你选的单句资料，不会实时同步整段聊天。不要放密码、验证码、地址或私密内容。手机断网时，依赖模型服务的聊天可能不可用。</p>
<h2>可选的本机校验工具</h2>
<p>需要校验接力条时，把同目录的 <a href="dsh-lingling-link-1.0.0.tgz">dsh-lingling-link-1.0.0.tgz</a> 传到手机。在本机引擎的「插件管理 → 已安装 → 从本地导入」选它。它仅校验和生成文字，不联网、不读屏、不代发、没有后台任务。手机操控由小屋原生能力提供，基础功能无需安装插件。</p>
<details><summary>展开设定全文</summary><textarea rows="12" readonly id="r">ROLE_HERE</textarea></details>
<p><button onclick="copyRole(this)">复制零零设定</button>　<a href="零零设定.txt">打开纯文本</a></p>
<p><small>如需还原，恢复小屋原有设定并在已安装里移除可选工具。无需重装 DSH Go。<a href="https://github.com/ccch1mneyyy/dsh-Go/blob/v1.6.1/docs/guide/zh/06-pets.md">查看小屋使用说明</a></small></p>
</section></main><script>async function copyRole(b){const t=document.getElementById('r');try{await navigator.clipboard.writeText(t.value);b.textContent='已复制'}catch{t.closest('details').open=true;t.select();b.textContent='全文已选中，请复制'}}</script></html>"""
(dest/'打开这里.html').write_text(page.replace('ROLE_HERE',html.escape(role)),'utf8')

import {spawn} from 'node:child_process';
import {looksLikeImageBuffer} from './safe-fetch.js';
export const MAX_SOURCE_IMAGE_BYTES=32*1024*1024;
const SCRIPT=String.raw`
import sys,io,warnings
from PIL import Image,ImageOps
warnings.simplefilter('error',Image.DecompressionBombWarning)
Image.MAX_IMAGE_PIXELS=100000000
limit=int(sys.argv[1])
raw=sys.stdin.buffer.read(32*1024*1024+1)
if len(raw)>32*1024*1024: raise ValueError('source too large')
im=Image.open(io.BytesIO(raw))
if im.width*im.height>100000000: raise ValueError('pixel limit')
im.seek(0)
im=ImageOps.exif_transpose(im)
im.thumbnail((2048,2048))
if im.mode!='RGB':
    rgba=im.convert('RGBA'); bg=Image.new('RGB',rgba.size,'white'); bg.paste(rgba,mask=rgba.getchannel('A')); im=bg
for side in (2048,1536,1024,768):
    im.thumbnail((side,side))
    for quality in (85,70,55):
        out=io.BytesIO(); im.save(out,format='JPEG',quality=quality,optimize=True)
        if out.tell()<=limit:
            sys.stdout.buffer.write(out.getvalue()); sys.exit(0)
raise ValueError('output too large')
`;
export async function prepareVisionImage(buffer,{maxBytes=4*1024*1024,python='C:/Users/USER/AppData/Local/Programs/Python/Python312/python.exe'}={}){
 if(!Buffer.isBuffer(buffer)||!looksLikeImageBuffer(buffer))throw Error('不是支持的图片');
 if(buffer.length>MAX_SOURCE_IMAGE_BYTES)throw Error('原图超过32MB，请压缩后重发');
 if(buffer.length<=maxBytes)return buffer;
 return new Promise((resolve,reject)=>{
  const child=spawn(python,['-c',SCRIPT,String(maxBytes)],{windowsHide:true,stdio:['pipe','pipe','pipe']});let chunks=[],size=0,done=false;
  const finish=(err,out)=>{if(done)return;done=true;clearTimeout(timer);err?reject(err):resolve(out);};
  const timer=setTimeout(()=>{child.kill();finish(Error('图片压缩超时'));},15000);
  child.on('error',()=>finish(Error('本地图片压缩组件不可用')));
  child.stdin.on('error',()=>{});child.stderr.on('data',()=>{});
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>maxBytes){child.kill();finish(Error('压缩后仍超过图片大小限制'));}else chunks.push(chunk);});
  child.on('close',code=>{const out=Buffer.concat(chunks);if(code!==0||!looksLikeImageBuffer(out))finish(Error('图片压缩失败或像素超过限制'));else finish(null,out);});
  child.stdin.end(buffer);
 });
}

"""Bounded, read-only sampling of one public Bilibili storyboard. No media files."""
import asyncio
import base64
import hashlib
import io
import json
import re
import sys
from urllib.parse import urlsplit

def samples(meta, raw):
    from PIL import Image
    w,h,cols,rows=(int(meta[k]) for k in ('img_x_size','img_y_size','img_x_len','img_y_len'))
    times=meta['index']
    if not (0<w<=1024 and 0<h<=1024 and 0<cols*rows<=400 and isinstance(times,list)):
        return []
    n=min(len(times)-1,cols*rows)
    if n<3:
        return []
    frames=[]
    with Image.open(io.BytesIO(raw)) as im:
        if im.width*im.height>24000000 or im.size!=(w*cols,h*rows):
            return []
        for i in sorted({int(n*f) for f in (0.17,0.51,0.85)}):
            x,y=i%cols*w,i//cols*h
            part=im.crop((x,y,x+w,y+h)).convert('RGB')
            part.thumbnail((448,320))
            buf=io.BytesIO()
            part.save(buf,'JPEG',quality=83)
            data=buf.getvalue()
            frames.append(dict(index=i,second=int(times[i+1]),sha256=hashlib.sha256(data).hexdigest(),
                               jpeg=base64.b64encode(data).decode('ascii')))
    return frames

async def collect(bvid):
    import httpx
    from bilibili_api import video
    if not re.fullmatch('BV[A-Za-z0-9]{10}',bvid):
        raise ValueError()
    meta=await video.Video(bvid=bvid).get_video_snapshot(pvideo=False,json_index=True)
    url=meta['image'][0]
    if url.startswith('//'):
        url='https:'+url
    u=urlsplit(url)
    if u.scheme!='https' or not (u.hostname or '').endswith('.hdslb.com') or u.port not in (443,None) or u.username:
        return []
    data=bytearray()
    async with httpx.AsyncClient(timeout=8,follow_redirects=False) as client:
        async with client.stream('GET',url,headers={'Referer':'https://www.bilibili.com/'}) as res:
            if res.status_code in (412,429,403):
                return {'cooldown':True}
            res.raise_for_status()
            async for chunk in res.aiter_bytes():
                data.extend(chunk)
                if len(data)>6_000_000:
                    return []
    return samples(meta,data)

if __name__=='__main__':
    try:
        print(json.dumps(asyncio.run(collect(sys.argv[1]))))
    except Exception as e:
        print(json.dumps({'cooldown':bool(re.search(r'-412|-352|-401',str(e)))}))

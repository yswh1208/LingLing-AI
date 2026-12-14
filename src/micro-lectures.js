import fs from 'node:fs';
let docs;
const norm=t=>t.normalize('NFKC').toUpperCase().replace(/\s/g,'');
export function lectures(query){
 try{
 docs??=JSON.parse(fs.readFileSync(new URL('../data/micro8086/slides.json',import.meta.url),'utf8')).map(r=>({...r,s:norm(r.t)}));
 const loc=query.match(/第?([1-8])章(?:第?(\d+)页)?/);
 const q=norm(query).replace(/微机原理|8086|怎么|为什么|什么|请问|零零|讲讲|课件|老师|帮我|这道题/g,'');
 const terms=new Set(q.match(/825[359]A?|74LS138|[A-Z]{2,}/g)||[]);
 for(const m of q.matchAll(/(?=([\u4e00-\u9fff]{2}))/g))terms.add(m[1]);
 const found=docs.filter(r=>!loc||r.ch===+loc[1]&&(!loc[2]||r.p===+loc[2]));
 const score=new Map(found.map(r=>[r,loc?1:0]));
 for(const t of [...terms].slice(0,40)){
 const hits=found.filter(r=>r.s.includes(t));
 for(const r of hits)score.set(r,score.get(r)+Math.log(1+docs.length/hits.length)*(1+Math.min(3,r.s.split(t).length-2)*.16));
 }
 return found.filter(r=>score.get(r)>0).sort((a,b)=>score.get(b)-score.get(a)).slice(0,3).map(r=>'【课件第'+r.ch+'章 PDF第'+r.p+'页】'+(r.t.replace(/[\uE000-\uF8FF]/g,' ').slice(0,530)||'仅图，需看原图')).join('\n');
 }catch{return '';}
}

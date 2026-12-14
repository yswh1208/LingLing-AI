import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {withFileLock} from '../file-lock.js';

export const NOTEBOOK_LIMIT=20_000_000_000;
const NAMES={lingling:'零零',feiyu:'大肥鱼',xiayizhou:'夏以昼'};
// 学习笔记 = 提炼对方的偏好/约定/重要事件；随手记 = 临时想法。两者分开存，便于检索和审阅。
const KINDS={study:'学习笔记',scratch:'随手记'};
const DEFAULT_KIND='study';
export class TeamNotebook {
  constructor({directory,lockFile,role,limit=NOTEBOOK_LIMIT}){
    if(!Object.hasOwn(NAMES,role))throw Error('无效记录角色');
    this.base=path.resolve(directory);this.lockFile=lockFile;this.role=role;this.limit=Math.min(NOTEBOOK_LIMIT,limit);
  }
  ensure(){fs.mkdirSync(this.base,{recursive:true});if(fs.lstatSync(this.base).isSymbolicLink()||path.resolve(fs.realpathSync(this.base)).toLowerCase()!==this.base.toLowerCase())throw Error('记录目录不能是链接或重定向目录');}
  size(){this.ensure();let total=0;const walk=dir=>{for(const ent of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,ent.name),stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('记录目录内有链接，暂停写入以保证容量和路径范围');if(stat.isDirectory())walk(file);else if(stat.isFile())total+=stat.size;else throw Error('记录目录内存在不支持的文件');}};walk(this.base);return total;}
  scope(key){if(!/^(?:private|group):[1-9]\d{0,11}(?:#[a-z0-9_]{1,32})?$/.test(key))throw Error('无效会话');return createHash('sha256').update(key).digest('hex').slice(0,24);}
  kindDir(kind){const name=KINDS[kind];if(!name)throw Error('记录类型只能是 study 或 scratch');return path.join(this.base,NAMES[this.role],name);}
  folder(key,kind=DEFAULT_KIND,create=false){this.ensure();let dir=this.kindDir(kind);for(const name of [this.scope(key)]){dir=path.join(dir,name);if(fs.existsSync(dir)){if(!fs.lstatSync(dir).isDirectory()||fs.lstatSync(dir).isSymbolicLink())throw Error('记录子目录无效');}else if(create)fs.mkdirSync(dir,{recursive:true});else return dir;}return dir;}
  // 按编号在两种记录类型里定位（编号全局唯一，UUID 不重复）
  target(key,id){if(!/^note-[a-f0-9-]{36}\.md$/.test(id))throw Error('记录编号无效');for(const kind of Object.keys(KINDS)){const file=path.join(this.folder(key,kind),id);if(fs.existsSync(file)){if(fs.lstatSync(file).isSymbolicLink()||!fs.lstatSync(file).isFile())throw Error('当前角色和会话没有这条记录');return {file,kind};}}throw Error('当前角色和会话没有这条记录');}
  async write(key,{title,content,kind=DEFAULT_KIND}){return withFileLock(this.lockFile,()=>{
    if(!Object.hasOwn(KINDS,kind))throw Error('记录类型只能是 study（学习笔记）或 scratch（随手记）');
    const heading=String(title||'随手记').replace(/[\r\n]/g,' ').slice(0,100),body=String(content||'').trim();
    if(!body)throw Error('记录内容不能为空');if(Buffer.byteLength(body)>256000)throw Error('单条记录最多256KB，请拆成多条');
    const id='note-'+randomUUID()+'.md',text='# '+heading+'\n\n角色：'+NAMES[this.role]+'\n类型：'+KINDS[kind]+'\n记录时间：'+new Date().toISOString()+'\n\n'+body+'\n',bytes=Buffer.byteLength(text);
    const used=this.size();if(used+bytes>this.limit)throw Error('随手记录已达20GB总容量限制，停止新增；不会自动删除旧记录');
    const file=path.join(this.folder(key,kind,true),id);fs.writeFileSync(file,text,{flag:'wx',mode:0o600});return {ok:true,id,kind,title:heading,bytes,usedBytes:used+bytes,limitBytes:this.limit,localOnly:true};
  });}
  list(key){const notes=[];for(const kind of Object.keys(KINDS)){const dir=this.folder(key,kind);if(!fs.existsSync(dir))continue;for(const id of fs.readdirSync(dir)){if(!/^note-[a-f0-9-]{36}\.md$/.test(id))continue;const file=path.join(dir,id),st=fs.statSync(file);notes.push({id,kind,bytes:st.size,updatedAt:st.mtime.toISOString()});}}notes.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));return {ok:true,notes:notes.slice(0,100),localOnly:true};}
  read(key,id){const {file,kind}=this.target(key,id);if(fs.statSync(file).size>260000)throw Error('记录过大，请在本机查看');return {ok:true,id,kind,content:fs.readFileSync(file,'utf8'),localOnly:true};}
  async remove(key,id){return withFileLock(this.lockFile,()=>{const {file}=this.target(key,id);fs.unlinkSync(file);return {ok:true,id,deleted:true};});}
  status(){const used=this.size();return {ok:true,usedBytes:used,limitBytes:this.limit,remainingBytes:Math.max(0,this.limit-used),withinLimit:used<=this.limit,localOnly:true};}
}

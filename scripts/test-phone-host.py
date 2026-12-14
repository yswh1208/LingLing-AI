from pathlib import Path
import sys, tempfile, subprocess, tarfile, threading, json
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'tools'))
import phone_host as h
with tempfile.TemporaryDirectory() as tmp:
    t=Path(tmp)
    pkg=h.build(t,t)
    with tarfile.open(pkg) as tar:
        assert set(tar.getnames())=={'package/'+f for f in ['index.js','desktop.pem','package.json','cordis.patch.yml']}
        tar.extractall(t,filter='data')
    srv=h.server('127.0.0.1',0,t,t/'state/phone-session')
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    js="""
import {client,apply} from './package/index.js';
import {readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
const {mobileGuide,phoneTask}=await import(process.argv[1]);
apply({effect:f=>f(),tools:{register:t=>assert.equal(t.name,'lingling_connect')}});
const ca=readFileSync('package/desktop.pem'),port=+process.argv[2];
const c=client(ca,port,true),pair={action:'配对',address:'127.0.0.1'};
assert(!(await client(ca,port)(pair)).pending);
assert((await client('',port,true)(pair)).error);
const p=await c(pair);
assert(p.pending);
assert(!(await c({action:'任务'})).ok);
console.log(p.code);
const lines=createInterface({input:process.stdin});
for await(const line of lines){
 assert((await c(pair)).ok);
 assert(!(await client(ca,port,true)(pair)).ok);
 const start=Date.now();
 const guide=(plain,isOwner=true,time=start)=>mobileGuide('.', [{plain,time,isOwner}]);
 assert.equal(guide('手机看题',false),'');
 assert.match(guide('手机看题'),/已创建/);
 assert.match(guide('手机看题'),/正在等/);
 assert.match(phoneTask('.','手机结果','desktop'),/另一个/);
 const task=await c({action:'任务'});
 assert(task.ok);
 assert(!(await c({action:'交题',formula:'验证码123456'})).ok);
 const q={action:'交题',formula:'x^2-5x+6=0'};
 const r=await c(q);
 assert(r.submitted&&r.answer.includes('x=2'));
 assert(!(await c(q)).ok);
 assert.match(guide('手机结果'),/x=3/);
 assert(!(await c({action:'任务'})).ok);
 assert((await c({action:'验算',formula:'求导 x^3'})).answer.includes('3*x^2'));
 assert.match(phoneTask('.','手机结果','qq',Date.now()+610000),/重新发起/);
 break;
}
"""
    p=subprocess.Popen([sys.argv[1],'--input-type=module','-e',js,(root/'src/lingling-mobile.js').as_uri(),str(srv.server_port)],cwd=t,stdout=subprocess.PIPE,stdin=subprocess.PIPE,text=True,encoding='utf8')
    code=p.stdout.readline().strip()
    assert len(code)==10
    s=srv.session
    s.approve('wrong')
    assert not s.active
    s.approve(code)
    assert s.active
    p.communicate('continue\n',timeout=25)
    assert p.returncode==0
    s.end=0
    assert not s.process(dict(action='配对',key='1'*64))['ok']
    s.close()
    srv.shutdown()
    srv.server_close()
    assert not list(s.state.glob('*.json'))
    print('TLS, pairing, isolation, formula, handoff, replay, expiry and cleanup passed')

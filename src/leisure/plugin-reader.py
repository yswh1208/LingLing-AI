import sys,json,asyncio,contextlib,os
from pathlib import Path
home=Path(sys.argv[1]).resolve()
os.environ['BILI_MCP_TOOLS']='bili_search,bili_subtitle,bili_comments'
sys.path.insert(0,str(home))
payload=json.loads(sys.stdin.read())
allowed={'bili_search','bili_subtitle','bili_comments'}
async def main():
    if payload.get('tool') not in allowed: raise ValueError('read-only tool not allowed')
    with contextlib.redirect_stdout(sys.stderr):
        import mcp_server
        value=await asyncio.wait_for(getattr(mcp_server,payload['tool'])(**payload.get('args',{})),timeout=90)
    print(value if isinstance(value,str) else json.dumps(value,ensure_ascii=False))
try: asyncio.run(main())
except Exception as e:
    print(json.dumps({'error':str(e)[:240]},ensure_ascii=False))
    sys.exit(1)

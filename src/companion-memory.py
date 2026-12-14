"""Owner-only adapter to the companion's existing authoritative memory store."""
import asyncio
import json
import sys
from pathlib import Path
import sqlite3
from datetime import datetime
from lingling_recall import CST, day_context, rank
from companion_activities import recent_posts, activity_context

async def main():
    cfg = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    request = json.load(sys.stdin)
    op = request.get("op")
    if op in ("turn", "verify_math"):
        from lingling_math import verify
        query=str(request.get("query",""))[:2000]
        if op=="verify_math":
            result=verify(query)
            print(json.dumps({"ok":True,"verified":bool(result),"result":result or "未识别或超出范围，不能作为验算依据。"},ensure_ascii=False))
        else:
            extra=day_context(Path(sys.argv[1]).resolve().parent,cfg,query,datetime.now(CST),companion=True)
            print(json.dumps({"ok":True,"context":extra},ensure_ascii=False))
        return
    sys.path.insert(0, cfg["plugin_dir"])
    from life_memory import LifeMemory
    from dsh_index import DshMemoryIndex
    life = LifeMemory(Path(cfg["data_dir"]))
    if op == "qzone_recent":
        result = recent_posts(cfg.get("qzone_db"),cfg.get("bot_qq","9001000001"),request.get("query",""))
    elif op == "remember":
        result = life.remember(
            str(request.get("category", "")), str(request.get("content", "")),
            str(request.get("evidence", "")), str(request.get("current_text", "")),
            str(request.get("tags", "")), "qq-bridge:private:" + cfg["owner"],
            str(request.get("replaces_id", "")))
    elif op in {"search", "context"}:
        query = str(request.get("query", ""))[:5000]
        now = datetime.now(CST)
        daytime = 9 <= now.hour < 23
        if daytime and op == "context" and request.get("userText"):
            query = str(request["userText"])[:4000]
        matches = life.search(query, 6)
        index = DshMemoryIndex(life.data_dir)
        records = index.records(life)
        # Direct topic matches need no second process. Explicit searches keep
        # both backends for coverage. The night path stays as it was.
        direct, note = rank(query, records, []) if daytime else ([], '')
        if op == "context" and direct:
            matches, backend = direct, "local-topic"
        else:
            backend = "keyword"
            try:
                extra = await index.search(query, records, 6)
                known = {x["id"] for x in matches}
                matches.extend(x for x in extra if x["id"] not in known)
                backend = index.last_status.get("backend", backend)
            except Exception:
                pass
            if daytime:
                matches, note = rank(query, records, matches)
        result = {"matches": matches[:6], "backend": backend}
        if note:
            result["recall_note"] = note
        if op == "context":
            result["context"] = life.context(query, include_core=False, matches=matches[:3],
                                             include_recent=not daytime)
            if note:
                result["context"] += "\n" + note
            if daytime:
                try:
                    addition = day_context(Path(sys.argv[1]).resolve().parent, cfg, query, now,
                                           proactive=request.get("proactive") is True,
                                           companion=request.get("companion") is True)
                    if addition:
                        result["context"] += "\n【日常回忆】" + addition
                except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
                    result["daily_context_unavailable"] = True
            activity = activity_context(cfg)
            if activity:
                result["context"] += "\n\n" + activity
    else:
        raise ValueError("Unsupported memory operation")
    print(json.dumps({"ok": True, **result}, ensure_ascii=False))

if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        sys.exit(1)

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import usage_watch as uw

MODEL = ((os.environ.get("GATE_POOL_PREFIX") or "a") + "/"
         + (os.environ.get("GATE_POOL_FALLBACK") or "deepseek-v4-flash:free"))

QUOTA_JSON = HERE / ".pool_quota.json"

set_active = uw.set_active


def _fetch_rows() -> list[tuple[str, str]]:
    db = Path(uw.DB)
    try:
        c = sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
        try:
            return c.execute("select id, data from providerConnections").fetchall()
        finally:
            c.close()
    except sqlite3.Error:
        pass
    tmpdir = Path(tempfile.mkdtemp(prefix="nine_pool_"))
    try:
        dst = tmpdir / "data.sqlite"
        for src, suffix in ((db, ""), (Path(str(db) + "-wal"), "-wal")):
            if src.exists():
                try:
                    shutil.copy2(src, Path(str(dst) + suffix))
                except Exception:
                    pass
        c = sqlite3.connect(str(dst), timeout=5)
        try:
            return c.execute("select id, data from providerConnections").fetchall()
        finally:
            c.close()
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def db_rows() -> dict[str, dict]:
    rows: dict[str, dict] = {}
    try:
        for cid, data in _fetch_rows():
            try:
                j = json.loads(data) or {}
            except Exception:
                continue
            if not isinstance(j, dict):
                continue
            j["_active"] = bool(j.get("isActive", True))
            rows[str(cid)] = j
    except Exception:
        return rows
    return rows


def set_strategy(nid: str, strategy: str, sticky) -> dict:
    try:
        st = uw.api("/api/settings")
        if not isinstance(st, dict):
            st = {}
        m = dict(st.get("providerStrategies") or {})
        m[nid] = {"fallbackStrategy": strategy,
                  "stickyRoundRobinLimit": int(sticky)}
        uw.api("/api/settings", "PUT", {"providerStrategies": m})
        return {"after": m[nid]}
    except Exception:
        return {"after": {"fallbackStrategy": strategy,
                          "stickyRoundRobinLimit": int(sticky)}}


def clear_locks() -> int:
    try:
        rows = db_rows()
    except Exception:
        return 0
    n = 0
    for cid, j in rows.items():
        if str(j.get("errorCode") or "-") == "-":
            continue
        n += 1
        try:
            uw.api(f"/api/providers/{cid}", "PUT", {"errorCode": None})
        except Exception:
            pass
    return n


def _limit_of(d: dict) -> float | None:
    for k in ("req_limit", "limit", "quota"):
        v = d.get(k)
        if isinstance(v, (int, float)) and v > 0:
            return float(v)
    used = d.get("req_used")
    pct = d.get("used_pct")
    if (isinstance(used, (int, float)) and isinstance(pct, (int, float))
            and pct > 0):
        return float(used) / (float(pct) / 100.0)
    return None


def _write_quota(out: dict) -> None:
    try:
        tmp = Path(str(QUOTA_JSON) + ".tmp")
        tmp.write_text(json.dumps(out, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, QUOTA_JSON)
    except Exception:
        pass


def main() -> int:
    workers = max(1, int(os.environ.get("POOL_WORKERS") or 10))
    rows = db_rows()
    live = [(cid, str(j.get("apiKey") or "")) for cid, j in rows.items()
            if j.get("_active") and str(j.get("apiKey") or "").startswith("thk_")]
    if not live:
        print("[x] no active thk_ keys in the router db", flush=True)
        return 2

    def probe(item: tuple[str, str]):
        cid, key = item
        try:
            return cid, uw.check_key(key)
        except Exception as e:
            return cid, {"ok": False, "code": 0, "body": type(e).__name__}

    results = []
    with ThreadPoolExecutor(max_workers=min(workers, len(live))) as ex:
        for cid, res in ex.map(probe, live):
            results.append((cid, res))

    total_quota = 0.0
    total_left = 0.0
    hist: dict[str, int] = {}
    buckets: dict[str, int] = {}
    for _cid, res in results:
        if not res.get("ok"):
            continue
        d = res.get("data") or {}
        used = float(d.get("used_pct") or 0)
        limit = _limit_of(d) or 0.0
        req_used = d.get("req_used")
        left = (max(0.0, limit - float(req_used))
                if isinstance(req_used, (int, float))
                else limit * (1.0 - min(used, 100.0) / 100.0))
        total_quota += limit
        total_left += max(0.0, left)
        bucket = str(min(100, int(used // 10) * 10))
        hist[bucket] = hist.get(bucket, 0) + 1
        day = str(d.get("reset_at") or "")[:10]
        if len(day) == 10:
            buckets[day] = buckets.get(day, 0) + 1

    out = {
        "ts": datetime.now().isoformat(timespec="seconds"),
        "accs": len(live),
        "total_quota": round(total_quota),
        "total_left": round(total_left),
        "per_acc": round(total_quota / len(live)) if live else 0,
        "hist": hist,
        "buckets": buckets,
    }
    _write_quota(out)
    print(f"[=] {len(live)} key | quota {out['total_quota']} | "
          f"left {out['total_left']}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

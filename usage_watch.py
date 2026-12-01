
from __future__ import annotations

import datetime
import hashlib
import hmac
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BASE = os.environ.get("ROUTER_URL", "http://127.0.0.1:20128").rstrip("/")
TOKEN = os.environ.get("ROUTER_TOKEN") or ""
NINE_TOKEN = os.environ.get("ROUTER_CLI_TOKEN") or ""
API_URL = "https://tokenharbor.ai/api/cli/free-tier"
MODE = (os.environ.get("USAGE_MODE") or "once").strip().lower()
POLL = float(os.environ.get("USAGE_POLL") or 15)
THRESHOLD = float(os.environ.get("USAGE_THRESHOLD") or 100)
WORKERS = max(1, int(os.environ.get("USAGE_WORKERS") or 10))
PROVIDER = (os.environ.get("USAGE_PROVIDER") or "a").strip()
ADOPT = (os.environ.get("USAGE_ADOPT") or "0").strip().lower() in (
    "1", "true", "yes", "on")

def _env_path(raw: str) -> Path:
    return Path(os.path.expandvars(raw)).expanduser()


def _home_dir() -> Path:
    for var in ("ROUTER_HOME", "DATA_DIR"):
        raw = (os.environ.get(var) or "").strip()
        if raw:
            return _env_path(raw)
    legacy = _env_path("~/.omniroute")
    if legacy.is_dir():
        return legacy
    if os.name == "nt":
        appdata = os.environ.get("APPDATA") or "~\\AppData\\Roaming"
        return _env_path(os.path.join(appdata, "omniroute"))
    if sys.platform == "darwin":
        fallback = _env_path("~/.config/9router")
        if fallback.is_dir():
            return fallback
        app_support = _env_path("~/Library/Application Support/9router")
        if app_support.is_dir():
            return app_support
        return fallback
    xdg = os.environ.get("XDG_CONFIG_HOME")
    if xdg:
        return _env_path(xdg) / "9router"
    return _env_path("~/.config/9router")


def _db_file(home: Path) -> Path:
    for cand in (home / "storage.sqlite", home / "db" / "data.sqlite"):
        if cand.exists():
            return cand
    return home / "storage.sqlite"


HOME = str(_home_dir())
DB = str(_db_file(Path(HOME)))
STATE = str(Path(__file__).resolve().parent / ".usage_state.json")

_print_lock = threading.Lock()


def out(*parts):
    with _print_lock:
        print(*parts, flush=True)


def _machine_id() -> str:
    try:
        if sys.platform == "darwin":
            r = subprocess.run(["ioreg", "-rd1", "-c", "IOPlatformExpertDevice"],
                               capture_output=True, text=True, timeout=10)
            m = re.search(r'"IOPlatformUUID"\s*=\s*"([^"]+)"', r.stdout or "")
            return m.group(1).lower() if m else ""
        if os.name == "nt":
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,
                                r"SOFTWARE\Microsoft\Cryptography", 0,
                                winreg.KEY_READ | getattr(winreg, "KEY_WOW64_64KEY", 0)) as k:
                return str(winreg.QueryValueEx(k, "MachineGuid")[0]).lower()
        for p in ("/var/lib/dbus/machine-id", "/etc/machine-id"):
            try:
                val = Path(p).read_text().strip()
                if val:
                    return val.lower()
            except OSError:
                pass
    except Exception:
        pass
    return ""


def _cli_salt() -> str:
    env = (os.environ.get("OMNIROUTE_CLI_SALT") or "").strip()
    if env:
        return env
    try:
        val = json.loads((Path(HOME) / "cli-token-salt.json").read_text()).get("salt") or ""
        if re.fullmatch(r"[0-9a-f]{64}", val):
            return val
    except Exception:
        pass
    return "omniroute-cli-auth-v1"


_CLI_TOKEN = {"v": None}


def cli_token() -> str:
    """Bearer the local router accepts for management routes: HMAC-SHA256 of the
    per-install salt keyed by the raw machine id (mirrors machineToken.ts)."""
    if NINE_TOKEN:
        return NINE_TOKEN
    if _CLI_TOKEN["v"] is not None:
        return _CLI_TOKEN["v"]
    _CLI_TOKEN["v"] = ""
    mid = _machine_id()
    if mid:
        try:
            _CLI_TOKEN["v"] = hmac.new(mid.encode(), _cli_salt().encode(),
                                       hashlib.sha256).hexdigest()
        except Exception:
            pass
    return _CLI_TOKEN["v"]


def api(path: str, method: str = "GET", body: dict | None = None):
    data = None
    headers = {"Accept": "application/json"}
    tok = cli_token()
    if tok:
        headers["x-omniroute-cli-token"] = tok
        headers["x-9r-cli-token"] = tok
    if TOKEN:
        headers["Authorization"] = "Bearer " + TOKEN
        headers["x-api-key"] = TOKEN
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=20) as r:
        raw = r.read().decode("utf-8", "replace")
    return json.loads(raw) if raw.strip().startswith(("{", "[")) else raw


def set_active(cid: str, active: bool) -> bool:
    try:
        api(f"/api/providers/{cid}", "PUT", {"isActive": active})
        return True
    except urllib.error.HTTPError as e:
        out(f"  ! PUT {cid[:8]} HTTP {e.code}")
        return False
    except Exception as e:
        out(f"  ! PUT {cid[:8]} {type(e).__name__}")
        return False




def node_id() -> str:
    nodes = api("/api/provider-nodes")
    nodes = nodes.get("nodes") if isinstance(nodes, dict) else nodes
    want = PROVIDER.strip()
    hit = [n for n in nodes if n.get("id") == want]
    if not hit:
        hit = [n for n in nodes if (n.get("name") or "").strip().lower() == want.lower()]
    if not hit:
        hit = [n for n in nodes
               if "tokenharbor" in (n.get("data") or {}).get("baseUrl", "").lower()
               or "tokenharbor" in str(n.get("baseUrl") or "").lower()]
    if not hit:
        names = ", ".join(sorted((n.get("name") or "?") for n in nodes))
        raise SystemExit(f"[x] provider '{PROVIDER}' not found. currently have: {names}")
    return hit[0]["id"]


def connections(nid: str) -> list[dict]:
    data = api("/api/providers")
    rows = data.get("connections") if isinstance(data, dict) else data
    return [c for c in rows if c.get("provider") == nid]


_KEYS_CACHE = {"at": 0.0, "sig": None, "val": {}}
_ENC_PREFIX = "enc:v1:"
_ENC_SALT = b"omniroute-field-encryption-v1"


def _env_secret() -> str:
    sec = (os.environ.get("STORAGE_ENCRYPTION_KEY") or "").strip()
    if sec:
        return sec
    try:
        for line in (Path(HOME) / ".env").read_text().splitlines():
            line = line.strip()
            if line.startswith("STORAGE_ENCRYPTION_KEY="):
                return line.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        pass
    return ""


def _decrypt(value: str) -> str:
    """enc:v1:<iv>:<ct>:<tag> — AES-256-GCM, key = scrypt(secret, static salt)."""
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    body = value[len(_ENC_PREFIX):].split(":")
    if len(body) != 3:
        return ""
    key = hashlib.scrypt(_env_secret().encode(), salt=_ENC_SALT,
                          n=16384, r=8, p=1, dklen=32)
    iv, ct, tag = (bytes.fromhex(x) for x in body)
    return AESGCM(key).decrypt(iv, ct + tag, None).decode()


def _keys_via_db_plain() -> dict[str, str]:
    # rows whose api_key was written before encryption, or a db we can decrypt
    val: dict[str, str] = {}
    if not os.path.exists(DB):
        return val
    try:
        rows = _rows_from_db()
    except Exception:
        return val
    secret = _env_secret()
    rc: dict[str, str] = {}
    for cid, raw in rows:
        if not raw:
            continue
        key = raw
        if raw.startswith("{"):
            try:
                key = (json.loads(raw) or {}).get("apiKey") or ""
            except Exception:
                continue
        if key.startswith(_ENC_PREFIX) and secret:
            m = rc.get(key)
            if m is None:
                try:
                    m = _decrypt(key)
                except Exception:
                    m = ""
                rc[key] = m
            key = m
        if key.startswith("thk_"):
            val[cid] = key
    return val


def _keys_via_cli() -> dict[str, str]:
    """Plaintext keys from the router DB (decrypted) or the router CLI; the API
    masks them. Cached until the database changes."""
    try:
        sig = os.stat(DB).st_mtime_ns
    except OSError:
        sig = None
    if sig is not None and sig == _KEYS_CACHE["sig"]:
        return _KEYS_CACHE["val"]
    val = _keys_via_db_plain()
    exe = shutil.which("omniroute")
    if not val and exe:
        try:
            r = subprocess.run([exe, "-q", "--output", "json", "auth", "export", "--force"],
                               capture_output=True, text=True, timeout=60)
            txt = re.sub(r"\x1b\[[0-9;]*m", "", r.stdout or "")
            m = re.search(r"^\s*(\[|\{)", txt, re.M)
            if m:
                for row in json.loads(txt[m.start():]):
                    key = row.get("apiKey") or ""
                    if row.get("id") and key.startswith("thk_"):
                        val[row["id"]] = key
        except Exception:
            pass
    _KEYS_CACHE.update({"at": time.time(), "sig": sig, "val": val})
    return val


def _rows_from_db() -> list[tuple[str, str]]:
    def query(conn):
        for table in ("provider_connections", "providerConnections"):
            for cols in ("id, api_key", "id, data"):
                try:
                    return list(conn.execute(f"select {cols} from {table}"))
                except sqlite3.Error:
                    continue
        raise sqlite3.Error("no provider table")

    try:
        c = sqlite3.connect(Path(DB).resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
        try:
            return query(c)
        finally:
            c.close()
    except sqlite3.Error:
        tmp = os.path.join(tempfile.gettempdir(), "usage_keys.sqlite")
        for src in (DB, DB + "-wal"):
            if os.path.exists(src):
                try:
                    shutil.copy2(src, tmp + (".wal" if src.endswith("-wal") else ""))
                except Exception:
                    pass
        try:
            c = sqlite3.connect(tmp)
            try:
                return query(c)
            finally:
                c.close()
        finally:
            for p in (tmp, tmp + ".wal"):
                try:
                    os.remove(p)
                except Exception:
                    pass


def read_keys(ids: set[str]) -> dict[str, str]:
    got = {cid: k for cid, k in _keys_via_cli().items() if cid in ids}
    if got:
        return got
    if not os.path.exists(DB):
        raise SystemExit(f"[x] router db not found: {DB}")
    for cid, raw in _rows_from_db():
        if cid not in ids or not raw:
            continue
        key = raw
        if raw.startswith("{"):
            try:
                key = (json.loads(raw) or {}).get("apiKey") or ""
            except Exception:
                continue
        if key.startswith("thk_"):
            got[cid] = key
    return got




def check_key(key: str) -> dict:
    req = urllib.request.Request(
        API_URL,
        headers={"Authorization": "Bearer " + key,
                 "Accept": "application/json",
                 "User-Agent": "curl/8.4.0"})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            j = json.loads(r.read().decode("utf-8", "replace"))
        return {"ok": True, "data": j}
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")[:120]
        except Exception:
            pass
        return {"ok": False, "code": e.code, "body": body}
    except Exception as e:
        return {"ok": False, "code": 0, "body": type(e).__name__}


def classify(res: dict) -> tuple[str, dict]:
    if not res.get("ok"):
        code = res.get("code") or 0
        if code in (401, 403):
            return "dead", {"code": code}
        return "unknown", {"code": code, "body": res.get("body", "")}
    d = res.get("data") or {}
    used = d.get("used_pct")
    used = float(used) if isinstance(used, (int, float)) else 0.0
    if d.get("exhausted") or used >= THRESHOLD:
        return "exhausted", d
    if used <= 0:
        return "zero", d
    return "ok", d


def fmt_reset(d: dict) -> str:
    raw = d.get("reset_at") or d.get("period_ends_at")
    if not raw:
        return "?"
    try:
        t = datetime.datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
        return t.astimezone().strftime("%d/%m %H:%M")
    except Exception:
        return str(raw)[:16]


def load_state() -> dict:
    try:
        with open(STATE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(st: dict) -> None:
    try:
        with open(STATE, "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=1)
    except Exception as e:
        out(f"  ! couldn't write state: {e}")


_KEYMAP: dict[str, str] = {}


def name_of(c: dict) -> str:
    psd = c.get("providerSpecificData") or {}
    nm = c.get("name") or c.get("email") or psd.get("prefix") or c["id"][:8]
    tail = (_KEYMAP.get(c["id"]) or "")[-6:]
    return f"{nm}·{tail}" if tail else str(nm)




def scan(apply: bool) -> dict:
    nid = node_id()
    rows = connections(nid)
    if not rows:
        raise SystemExit(f"[x] provider '{PROVIDER}' has no accs")
    keys = read_keys({c["id"] for c in rows})
    _KEYMAP.update(keys)
    live = [c for c in rows if c["id"] in keys]
    out(f"[i] provider {PROVIDER!r} | {len(rows)} acc, {len(live)} key thk_ "
        f"| scanning {WORKERS} threads")
    if not live:
        raise SystemExit("[x] couldn't read any apiKey from router sqlite")

    t0 = time.monotonic()
    results: dict[str, tuple[str, dict]] = {}

    def work(c: dict):
        res = check_key(keys[c["id"]])
        results[c["id"]] = classify(res)

    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        list(ex.map(work, live))

    st = load_state()
    now = time.time()
    counts = {"dead": 0, "exhausted": 0, "low": 0, "zero": 0, "ok": 0, "unknown": 0}
    kill, revive, detail = [], [], []
    for c in live:
        cid = c["id"]
        grp, d = results.get(cid, ("unknown", {}))
        counts[grp] = counts.get(grp, 0) + 1
        used = d.get("used_pct") if grp in ("ok", "zero", "exhausted", "low") else None
        if grp in ("dead", "exhausted", "low"):
            detail.append((c, grp, d))
            if (apply and not c.get("isActive") and ADOPT
                    and cid not in st):
                st[cid] = {"name": name_of(c), "at": now,
                           "why": grp, "reset": d.get("reset_at") or ""}
                out(f"[~] adopting {name_of(c)} ({grp}) -> will re-enable after reset")
            if apply and c.get("isActive") and set_active(cid, False):
                kill.append(cid)
                st[cid] = {"name": name_of(c), "at": now,
                           "why": grp, "reset": d.get("reset_at") or ""}
                out(f"[-] disabled {name_of(c)} | {grp}"
                    + (f" | used {used:.0f}% | reset {fmt_reset(d)}" if used is not None else ""))
        elif grp in ("ok", "zero"):
            rec = st.get(cid)
            if not rec:
                continue
            reset_raw = rec.get("reset") or ""
            due = True
            if reset_raw:
                try:
                    rt = datetime.datetime.fromisoformat(
                        str(reset_raw).replace("Z", "+00:00")).timestamp()
                    due = now >= rt
                except Exception:
                    due = True
            if not due:
                continue
            if apply and not c.get("isActive") and set_active(cid, True):
                st.pop(cid, None)
                revive.append(cid)
                out(f"[+] re-enabled {name_of(c)} | used {used:.0f}%")

    elapsed = time.monotonic() - t0
    out("")
    out(f"[=] {len(live)} key | ok {counts['ok']} | empty {counts['zero']} | "
        f"hit bottom {counts['exhausted']} | dead {counts['dead']} | error {counts['unknown']}"
        f"  ({elapsed:.1f}s)")
    if apply:
        on = sum(1 for c in conns_cache(rows, kill, revive) if c.get("isActive"))
        out(f"[=] enabled {on} / disabled {len(rows) - on}")
        out(f"[=] this run: disabled {len(kill)}, enabled {len(revive)}")
    else:
        out("[i] view mode: nothing changed")
    if detail and apply:
        out("")
        out("[details] accs disabled:")
        for c, grp, d in detail[:40]:
            used = d.get("used_pct")
            u = f"{used:.0f}%" if isinstance(used, (int, float)) else "?"
            out(f"   {name_of(c):<12} {grp:<9} {u:>5}  reset {fmt_reset(d)}")
        if len(detail) > 40:
            out(f"   ... +{len(detail) - 40}")
    near = []
    for c in live:
        grp, d = results.get(c["id"], ("", {}))
        used = d.get("used_pct")
        if grp in ("ok", "zero") and isinstance(used, (int, float)) and used >= 80:
            near.append((used, name_of(c), fmt_reset(d)))
    if near:
        near.sort(reverse=True)
        out("")
        out(f"[!] {len(near)} keys nearly empty (>=80%):")
        for used, nm, rs in near[:20]:
            out(f"   {nm:<12} {used:5.0f}%  reset {rs}")
    if apply:
        save_state(st)
    return {"kill": len(kill), "revive": len(revive), "counts": counts}


def conns_cache(rows: list[dict], kill: list[str], revive: list[str]) -> list[dict]:
    k, r = set(kill), set(revive)
    out_rows = []
    for c in rows:
        d = dict(c)
        if c["id"] in k:
            d["isActive"] = False
        if c["id"] in r:
            d["isActive"] = True
        out_rows.append(d)
    return out_rows


def reenable_all() -> int:
    st = load_state()
    if not st:
        out("[i] state empty: no accs disabled by this tool yet")
        return 0
    nid = node_id()
    rows = {c["id"]: c for c in connections(nid)}
    n = 0
    for cid, rec in list(st.items()):
        c = rows.get(cid)
        if not c:
            st.pop(cid, None)
            continue
        if set_active(cid, True):
            st.pop(cid, None)
            n += 1
            out(f"[+] enabled {rec.get('name') or cid[:8]}")
    save_state(st)
    out(f"[=] re-enabled {n} accs")
    return n


def main() -> int:
    try:
        api("/api/provider-nodes")
    except Exception as e:
        print(f"[x] can't reach {BASE} ({e}). is the router running?")
        return 2

    if MODE == "enable":
        reenable_all()
        return 0
    if MODE in ("status", "dry"):
        scan(False)
        return 0
    if MODE == "watch":
        out(f"[i] watch: scan every {POLL:g} min, Ctrl+C to stop")
        try:
            while True:
                out("")
                out(f"=== {time.strftime('%H:%M:%S')} ===")
                try:
                    scan(True)
                except SystemExit as e:
                    out(str(e))
                time.sleep(max(30.0, POLL * 60))
        except KeyboardInterrupt:
            out("\n[i] stopped")
        return 0
    scan(True)
    return 0


if __name__ == "__main__":
    sys.exit(main())

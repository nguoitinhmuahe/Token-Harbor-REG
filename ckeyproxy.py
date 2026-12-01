"""ckey.vn rotating proxy client (network mode "ckey").

Buy a keyproxy at https://ckey.vn, then every call to
https://ckey.vn/api/getproxyxoay returns one live session:

    {"status": 100, "message": "proxy nay se die sau 1777s",
     "proxyhttp": "ip:port:user:pass", "proxysocks5": "...",
     "Nha Mang": "fpt", "Vi Tri": "HaNoi1"}

The session dies on its own after a few minutes, so `pick()` hands the same
session to `per_ip` accounts and then asks for a fresh one.

Config comes from REG_PROXY_KEY / REG_PROXY_CARRIER / REG_PROXY_PROVINCE /
REG_PROXY_WHITELIST, falling back to .ckey_proxy.json (gitignored).
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_FILE = os.environ.get("REG_PROXY_CONFIG") or os.path.join(HERE, ".ckey_proxy.json")
STATE_FILE = os.environ.get("REG_PROXY_STATE") or os.path.join(HERE, ".ckey_session.json")
API = "https://ckey.vn/api/getproxyxoay"
UA = "TokenHarborREG/1.0"
TTL_DEFAULT = 900          # session lifetime when the API does not state one
TTL_MIN, TTL_MAX = 60, 3600

_lock = threading.Lock()
_session: dict = {}
_cooldowns: dict = {}      # key index -> unix time the key may rotate again
_state: dict = {"next": 0}  # round-robin cursor over the key list


def _load_state() -> dict:
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            raw = json.load(f) or {}
    except (OSError, ValueError):
        return {}
    now = time.time()
    if "session" in raw or "cooldowns" in raw:
        _cooldowns.update({str(k): float(v)
                           for k, v in (raw.get("cooldowns") or {}).items()
                           if float(v) > now})
        _state["next"] = int(raw.get("next") or 0)
        s = raw.get("session") or {}
    else:
        s = raw  # older flat state file
    return s if s.get("server") and s.get("expires", 0) > now else {}


def _save_state() -> None:
    try:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"session": _session, "cooldowns": _cooldowns,
                       "next": _state["next"]}, f)
        os.chmod(tmp, 0o600)
        os.replace(tmp, STATE_FILE)
    except OSError:
        pass


_session.update(_load_state())


def _conf() -> tuple:
    """(keys, carrier, province, whitelist) - REG_PROXY_KEYS wins over the file."""
    file_cfg = {}
    try:
        with open(CONFIG_FILE, encoding="utf-8") as f:
            file_cfg = json.load(f) or {}
    except (OSError, ValueError):
        file_cfg = {}
    raw = os.environ.get("REG_PROXY_KEYS")
    if raw is not None:
        keys = [k for k in re.split(r"[,\s]+", raw) if k]
    else:
        keys = [str(k).strip() for k in (file_cfg.get("keys") or []) if str(k).strip()]
        key = (os.environ.get("REG_PROXY_KEY") or file_cfg.get("key") or "").strip()
        if key and key not in keys:
            keys.insert(0, key)
    carrier = (os.environ.get("REG_PROXY_CARRIER") or file_cfg.get("carrier")
               or "random").strip().lower()
    province = str(os.environ.get("REG_PROXY_PROVINCE")
                   or file_cfg.get("province") or "0").strip()
    whitelist = (os.environ.get("REG_PROXY_WHITELIST")
                 or file_cfg.get("whitelist") or "").strip()
    return keys, carrier, province, whitelist


def _split(raw: str):
    host, port, user, password = raw.rsplit(":", 3)
    if not host or not port.isdigit():
        raise ValueError("bad proxy string")
    return host, int(port), user, password


def _ttl(message: str) -> int:
    m = re.search(r"(\d+)\s*s", message or "")
    if not m:
        return TTL_DEFAULT
    return max(TTL_MIN, min(TTL_MAX, int(m.group(1))))


def _fetch_one(key: str, carrier: str, province: str, whitelist: str):
    """One API call. Returns (session, seconds until this key may rotate)."""
    params = {"keyproxy": key, "nhamang": carrier, "tinhthanh": province}
    if whitelist:
        params["whitelist"] = whitelist
    url = API + "?" + urllib.parse.urlencode(params)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=25) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
    except Exception as e:
        print(f"[PROXY] gọi API lỗi {type(e).__name__}: {str(e)[:120]}")
        return None, 0
    if str(data.get("status")) != "100" or not data.get("proxyhttp"):
        msg = str(data.get("message") or data)
        print(f"[PROXY] API từ chối: {msg[:160]}")
        # "Con 51s moi co the doi proxy" — this key is pinned for N seconds.
        m = re.search(r"(\d+)\s*s", msg)
        return None, max(5, min(TTL_MAX, int(m.group(1)))) if m else 0
    try:
        host, port, user, password = _split(str(data["proxyhttp"]))
    except (ValueError, KeyError):
        print(f"[PROXY] proxyhttp lạ: {str(data.get('proxyhttp'))[:80]}")
        return None, 0
    ttl = _ttl(data.get("message"))
    return {
        "server": f"http://{host}:{port}",
        "username": user,
        "password": password,
        "ip": host,
        "carrier": str(data.get("Nha Mang") or carrier),
        "location": str(data.get("Vi Tri") or ""),
        "expires": time.time() + ttl,
        "ttl": ttl,
    }, 0


def fetch():
    """Ask ckey.vn for one session, rotating through the key list.

    Returns (session, seconds_until_a_key_frees_up). Keys that answered
    "Con Ns moi co the doi proxy" or just served a session are put on that
    cooldown, so the next rotation moves to a different key instead of
    burning the same one.
    """
    keys, carrier, province, whitelist = _conf()
    if not keys:
        print("[PROXY] thiếu keyproxy (REG_PROXY_KEYS, REG_PROXY_KEY hoặc .ckey_proxy.json)")
        return None, 0
    now = time.time()
    start = int(_state.get("next") or 0) % len(keys)
    waits = []
    for offset in range(len(keys)):
        i = (start + offset) % len(keys)
        left = _cooldowns.get(str(i), 0) - now
        if left > 0:
            waits.append(left)
            continue
        got, wait = _fetch_one(keys[i], carrier, province, whitelist)
        _state["next"] = (i + 1) % len(keys)
        if got:
            _cooldowns[str(i)] = now + 60
            return got, 0
        if wait:
            _cooldowns[str(i)] = now + wait
            waits.append(wait)
    if waits:
        print(f"[PROXY] hết key rảnh, key sớm nhất sau {int(min(waits))}s")
    return None, max(5, int(min(waits))) if waits else 0


def invalidate() -> None:
    """Drop the current session so the next pick() asks for a new exit IP."""
    with _lock:
        _session.clear()
        _save_state()


def pick(per_ip: int = 1):
    """Reuse a session for `per_ip` accounts, then rotate.

    ckey.vn allows at most one new session per minute ("Con Ns moi co the doi
    proxy"); until that passes the live session keeps serving. Blocking
    (urllib), call via asyncio.to_thread.
    """
    now = time.time()
    per_ip = max(1, int(per_ip))
    with _lock:
        s = _session
        live = bool(s.get("server")) and now < s.get("expires", 0)
        if live and (s.get("used", 0) < per_ip or now < s.get("cooldown_until", 0)):
            s["used"] = s.get("used", 0) + 1
            _save_state()
            return dict(s)
        got, wait = fetch()
        if got is None:
            if live and wait:
                s["cooldown_until"] = now + wait
                s["used"] = s.get("used", 0) + 1
                _save_state()
                print(f"[PROXY] giữ session {s['server']} thêm {wait}s")
                return dict(s)
            return dict(s) if live else None
        got["used"] = 1
        got["cooldown_until"] = now + 60
        _session.clear()
        _session.update(got)
        _save_state()
        print(f"[PROXY] session mới {got['server']} {got['carrier']} "
              f"{got['location']} ({got['ttl']}s, {per_ip} acc)")
        return dict(got)


def playwright(proxy: dict) -> dict:
    """Playwright/Camoufox proxy descriptor, credentials included when present."""
    out = {"server": proxy["server"]}
    if proxy.get("username"):
        out["username"] = proxy["username"]
        out["password"] = proxy["password"]
    return out


def locale_tz(ip: str):
    """(locale, timezone) for the exit IP, so the browser matches the proxy."""
    try:
        req = urllib.request.Request("https://ipwho.is/" + ip, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=6) as r:
            g = json.loads(r.read().decode("utf-8", "replace"))
    except Exception:
        return None
    tz = (g.get("timezone") or {}).get("id")
    if not tz or g.get("success") is False:
        return None
    cc = (g.get("country_code") or "").upper()
    return ("vi-VN" if cc == "VN" else cc or "en-US", tz)


def main() -> int:
    if "--check" in sys.argv or len(sys.argv) == 1:
        p = pick()
        if not p:
            return 1
        left = int(p["expires"] - time.time())
        print(json.dumps({k: p[k] for k in ("server", "ip", "carrier", "location")}
                         | {"ttl_left": left}, ensure_ascii=False, indent=2))
        print("locale/tz:", locale_tz(p["ip"]))
        return 0
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

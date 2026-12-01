
from __future__ import annotations

import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

_WIN = sys.platform.startswith("win") or os.name == "nt"
_DARWIN = sys.platform == "darwin"

MULTI = (
    "hong-kong", "south-korea", "united-kingdom", "united-states", "new-zealand",
    "sri-lanka", "south-africa", "costa-rica", "el-salvador", "saudi-arabia",
    "united-arab-emirates", "dominican-republic", "czech-republic", "isle-of-man",
    "the-netherlands", "australia", "singapore", "japan", "india", "canada",
)
MULTI = tuple(sorted(MULTI, key=len, reverse=True))

BLOCKED = ("china", "hong-kong", "macau", "cuba", "iran", "north-korea",
           "syria", "russia", "belarus", "myanmar", "venezuela", "sudan")

IP_URLS = ("https://ipwho.is/", "https://api.ipify.org", "https://ifconfig.me/ip")
IP_URLS4 = ("https://api4.ipify.org", "https://ipv4.icanhazip.com")
IP_RE = re.compile(r"[0-9a-fA-F:.]{7,45}")

_LOCK = threading.RLock()
_LOCK_PATH = os.path.join(tempfile.gettempdir(), "expressvpnctl.lock")
_LOCK_STALE = 240.0

_WIN_CTL = r"C:\Program Files\ExpressVPN\expressvpnctl.exe"
_SCUTIL_RE = re.compile(
    r'(\S+)\s+\(([^)]+)\)\s+VPN\s+\(([^)]*)\)\s+"([^"]+)"')
_SCUTIL_RE_STATUS_FIRST = re.compile(
    r'\(([^)]+)\)\s+(\S+)\s+VPN\s+\(([^)]*)\)\s+"([^"]+)"')


def _which(name: str) -> str:
    try:
        return shutil.which(name) or ""
    except OSError:
        return ""


def _env_ctl() -> str:
    path = (os.environ.get("EXPRESSVPNCTL") or "").strip()
    return path if path and os.path.isfile(path) else ""


if _WIN:
    CTL = (os.environ.get("EXPRESSVPNCTL") or "").strip() or _WIN_CTL
else:
    CTL = _env_ctl() or _which("expressvpnctl")

_NORD = _which("nordvpn") if _DARWIN else ""
_SCUTIL = _which("scutil") if _DARWIN else ""


class _FileLock:

    def __enter__(self):
        end = time.monotonic() + 120
        while True:
            try:
                fd = os.open(_LOCK_PATH, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, str(os.getpid()).encode())
                os.close(fd)
                return self
            except FileExistsError:
                try:
                    age = time.time() - os.path.getmtime(_LOCK_PATH)
                except OSError:
                    age = 0.0
                if age > _LOCK_STALE:
                    try:
                        os.remove(_LOCK_PATH)
                    except OSError:
                        pass
                    continue
                if time.monotonic() > end:
                    return self
                time.sleep(0.15)

    def __exit__(self, *exc):
        try:
            os.remove(_LOCK_PATH)
        except OSError:
            pass
        return False


def _run(argv: list[str], timeout: float) -> str:
    kw = {}
    if _WIN:
        kw["creationflags"] = 0x08000000
    else:
        env = dict(os.environ)
        env["LC_ALL"] = "C"
        env["LANG"] = "C"
        kw["env"] = env
    with _LOCK:
        with _FileLock():
            try:
                p = subprocess.run(argv, capture_output=True, text=True,
                                   timeout=timeout, **kw)
                return (p.stdout or "") + (p.stderr or "")
            except (OSError, subprocess.SubprocessError, ValueError):
                return ""


def _scutil_services() -> list[tuple[str, str, str]]:
    if not _SCUTIL:
        return []
    out = _run([_SCUTIL, "--nc", "list"], 15)
    found = []
    for line in out.splitlines():
        m = _SCUTIL_RE.search(line)
        if m:
            uuid, status, bundle, name = m.groups()
        else:
            m = _SCUTIL_RE_STATUS_FIRST.search(line)
            if not m:
                continue
            status, uuid, bundle, name = m.groups()
        if "tailscale" in name.lower() or "tailscale" in bundle.lower():
            continue
        found.append((uuid, status, name))
    return found


try:
    _SCUTIL_PROBE = _scutil_services() if _DARWIN else []
except Exception:
    _SCUTIL_PROBE = []


def _select_backend() -> str:
    if _WIN:
        return "expressvpn"
    if _DARWIN:
        if CTL:
            return "expressvpn"
        if _NORD:
            return "nordvpn"
        if _SCUTIL_PROBE:
            return "scutil"
    return "none"


_BACKEND = _select_backend()
_FIX_SPLIT = ("nordvpn set routing off" if _BACKEND == "nordvpn"
              else "expressvpnctl set splittunnel false")


def backend() -> str:
    return _BACKEND


def available() -> bool:
    return _BACKEND != "none"


def describe() -> str:
    if _BACKEND == "expressvpn":
        return f"ExpressVPN CLI: {CTL}"
    if _BACKEND == "nordvpn":
        return f"NordVPN CLI: {_NORD}"
    if _BACKEND == "scutil":
        names = [n for _, _, n in _SCUTIL_PROBE]
        return (f"system VPN profiles via scutil ({len(names)}): "
                + ", ".join(names))
    return "no VPN CLI found; registrations will use the current connection"


def _first(out: str, skip: tuple[str, ...] = ()) -> str:
    for line in out.splitlines():
        line = line.strip()
        if line and not line.startswith("[") and line not in skip:
            return line
    return ""


def _nord_field(out: str, key: str) -> str:
    key = key.lower()
    for line in out.splitlines():
        k, sep, value = line.partition(":")
        if sep and k.strip().lower() == key:
            return value.strip()
    return ""


def _nord_status() -> str:
    return _run([_NORD, "status"], 20) if _NORD else ""


def _scutil_status(name: str) -> str:
    if not _SCUTIL or not name:
        return ""
    out = _run([_SCUTIL, "--nc", "status", name], 20)
    lines = out.strip().splitlines()
    return lines[0].strip() if lines else ""


def _scutil_pick(target: str | None) -> str:
    services = _scutil_services()
    if not services:
        return ""
    if target:
        want = target.strip().lower()
        for _, _, name in services:
            low = name.lower()
            if want == low or want in low or low in want:
                return name
        fam = family(target)
        for _, _, name in services:
            if fam and fam in "-".join(name.lower().split()):
                return name
    for _, _, name in services:
        if not _scutil_status(name).lower().startswith("connected"):
            return name
    return services[0][2]


def _b_regions() -> list[str]:
    if _BACKEND == "expressvpn":
        out = ctl("get", "regions", timeout=30)
        names = []
        for line in out.splitlines():
            line = line.strip()
            if line and not line.startswith("[") and line != "smart":
                names.append(line)
        return names
    if _BACKEND == "nordvpn":
        out = _run([_NORD, "countries"], 30)
        names = []
        for chunk in out.replace("\n", ",").split(","):
            name = "-".join(chunk.lower().split())
            if name and name != "countries":
                names.append(name)
        return list(dict.fromkeys(names))
    if _BACKEND == "scutil":
        return [name for _, _, name in _scutil_services()]
    return []


def _b_state() -> str:
    if _BACKEND == "expressvpn":
        out = _first(ctl("get", "connectionstate", timeout=20), ("Unknown",))
        return out or "Unknown"
    if _BACKEND == "nordvpn":
        value = _nord_field(_nord_status(), "Status").lower()
        if value.startswith("connected"):
            return "Connected"
        if value.startswith("reconnect") or value.startswith("connecting"):
            return "Connecting"
        if value.startswith("disconnect"):
            return "Disconnected"
        return "Unknown"
    if _BACKEND == "scutil":
        states = [_scutil_status(n).lower() for _, _, n in _scutil_services()]
        if any(s.startswith("connected") for s in states):
            return "Connected"
        if any(s.startswith("connecting") for s in states):
            return "Connecting"
        return "Disconnected"
    return "Unknown"


def _b_region() -> str:
    if _BACKEND == "expressvpn":
        return _first(ctl("get", "region", timeout=20), ("smart",))
    if _BACKEND == "nordvpn":
        out = _nord_status()
        return _nord_field(out, "Hostname") or _nord_field(out, "City")
    if _BACKEND == "scutil":
        for _, _, name in _scutil_services():
            if _scutil_status(name).lower().startswith("connected"):
                return name
        return ""
    return ""


def _b_netlock() -> str:
    if _BACKEND == "expressvpn":
        return _first(ctl("get", "networklock", timeout=20)).lower()
    if _BACKEND == "nordvpn":
        enabled = _nord_field(_nord_status(), "Kill Switch").lower()
        return "true" if enabled == "enabled" else "false"
    return ""


def _b_set_netlock(on: bool, timeout: float = 30.0) -> bool:
    want = "true" if on else "false"
    if _BACKEND == "expressvpn":
        ctl("set", "networklock", want, timeout=timeout)
        return networklock() == want
    if _BACKEND == "nordvpn":
        _run([_NORD, "set", "killswitch", "on" if on else "off"], timeout)
        return networklock() == want
    return False


def _b_split_on() -> bool:
    if _BACKEND == "expressvpn":
        return _first(ctl("get", "splittunnel", timeout=20)).lower() == "true"
    if _BACKEND == "nordvpn":
        return _nord_field(_nord_status(), "Routing").lower() == "enabled"
    return False


def _b_set_split(on: bool, timeout: float = 30.0) -> None:
    if _BACKEND == "expressvpn":
        ctl("set", "splittunnel", "true" if on else "false", timeout=timeout)
    elif _BACKEND == "nordvpn":
        _run([_NORD, "set", "routing", "on" if on else "off"], timeout)


def _b_connect(target: str | None, timeout: float = 90.0) -> str:
    if _BACKEND == "expressvpn":
        return ctl("connect", timeout=timeout)
    if _BACKEND == "nordvpn":
        argv = [_NORD, "connect"] + ([target] if target else [])
        return _run(argv, timeout)
    if _BACKEND == "scutil":
        name = _scutil_pick(target)
        return _run([_SCUTIL, "--nc", "start", name], timeout) if name else ""
    return ""


def _b_disconnect(timeout: float = 30.0) -> None:
    if _BACKEND == "expressvpn":
        ctl("disconnect", timeout=timeout)
    elif _BACKEND == "nordvpn":
        _run([_NORD, "disconnect"], timeout)
    elif _BACKEND == "scutil":
        for _, _, name in _scutil_services():
            if _scutil_status(name).lower().startswith("connected"):
                _run([_SCUTIL, "--nc", "stop", name], timeout)


def ctl(*args: str, timeout: float = 60.0) -> str:
    if _BACKEND == "expressvpn" or _BACKEND == "none":
        return _run([CTL, *args], timeout)
    a = tuple(str(x) for x in args)
    if _BACKEND == "nordvpn":
        if a == ("get", "connectionstate"):
            return _b_state()
        if a == ("get", "region"):
            return _b_region()
        if a == ("get", "regions"):
            return "\n".join(_b_regions())
        if a == ("get", "networklock"):
            return _b_netlock()
        if a == ("get", "splittunnel"):
            return "true" if _b_split_on() else "false"
        if a == ("connect",):
            return _b_connect(None, timeout)
        if a == ("disconnect",):
            _b_disconnect(timeout)
            return ""
        if a[:2] == ("set", "networklock") and len(a) == 3:
            _b_set_netlock(a[2].lower() == "true", timeout)
            return ""
        if a[:2] == ("set", "splittunnel") and len(a) == 3:
            _b_set_split(a[2].lower() == "true", timeout)
            return ""
        return ""
    if _BACKEND == "scutil":
        if a == ("get", "connectionstate"):
            return _b_state()
        if a == ("get", "region"):
            return _b_region()
        if a == ("get", "regions"):
            return "\n".join(_b_regions())
        if a == ("get", "splittunnel"):
            return "false"
        if a == ("connect",):
            return _b_connect(None, timeout)
        if a == ("disconnect",):
            _b_disconnect(timeout)
            return ""
        return ""
    return ""


def regions() -> list[str]:
    return _b_regions()


def family(name: str) -> str:
    base = re.sub(r"-\(via-[^)]*\)$", "", name.lower())
    base = re.sub(r"-\d+$", "", base)
    for m in MULTI:
        if base == m or base.startswith(m + "-"):
            return m
    return base.split("-")[0]


def is_blocked(name: str) -> bool:
    return family(name) in BLOCKED


def pool() -> list[str]:
    allow = [a.strip().lower() for a in
             (os.environ.get("VPN_REGIONS") or "").split(",") if a.strip()]
    out = []
    for r in regions():
        if is_blocked(r):
            continue
        if allow and family(r) not in allow:
            continue
        out.append(r)
    return out


def state() -> str:
    return _b_state()


def status() -> str:
    return state()


def region() -> str:
    return _b_region()


def wait_state(want: str, sec: float = 60.0) -> bool:
    end = time.monotonic() + sec
    while time.monotonic() < end:
        if state() == want:
            return True
        time.sleep(0.8)
    return state() == want


NETLOCK_TIMEOUT = ("Disconnecting", "DisconnectingToReconnect", "Connecting",
                   "Reconnecting")


def networklock() -> str:
    return _b_netlock()


def set_networklock(on: bool) -> bool:
    return _b_set_netlock(on, 30)


def public_ip(retries: int = 1) -> str | None:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    for _ in range(max(1, retries)):
        for url in IP_URLS:
            try:
                req = urllib.request.Request(
                    url, headers={"User-Agent": "Mozilla/5.0"})
                raw = urllib.request.urlopen(req, timeout=10, context=ctx).read()
                text = raw.decode("utf-8", "replace").strip()
                if text.startswith("{"):
                    text = (json.loads(text).get("ip") or "").strip()
                if IP_RE.fullmatch(text):
                    return text
            except Exception:
                continue
        time.sleep(0.5)
    return None


def public_ip4(retries: int = 1) -> str | None:
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    for _ in range(max(1, retries)):
        for url in IP_URLS4:
            try:
                req = urllib.request.Request(
                    url, headers={"User-Agent": "Mozilla/5.0"})
                raw = urllib.request.urlopen(req, timeout=10, context=ctx).read()
                text = raw.decode("utf-8", "replace").strip()
                if IP_RE.fullmatch(text) and ":" not in text:
                    return text
            except Exception:
                continue
        time.sleep(0.5)
    return None


def split_on() -> bool:
    return _b_split_on()


def online(tries: int = 3) -> bool:
    for i in range(max(1, tries)):
        if public_ip(1):
            return True
        if i + 1 < tries:
            time.sleep(0.8)
    return False


def current_ip() -> str | None:
    return public_ip()


def _connect_once(target: str | None, wait: float) -> str | None:
    if _BACKEND == "none":
        return public_ip(1)
    if _BACKEND == "expressvpn":
        if target:
            ctl("set", "region", target, timeout=30)
        ctl("connect", timeout=90)
    else:
        _b_connect(target, 90)
    if not wait_state("Connected", wait):
        return None
    ip = public_ip4(2) or public_ip(2)
    return ip


def connect(target: str | None = None, wait: float = 75.0, tries: int = 2,
            avoid_ip: str | None = None) -> bool:
    if _BACKEND == "none":
        return bool(public_ip(1))
    for attempt in range(1, tries + 1):
        ip = _connect_once(target, wait)
        if ip and (avoid_ip is None or ip != avoid_ip):
            return True
        if ip:
            print(f"[VPN] IP trùng ({ip}) -> reconnect lấy server khác")
        else:
            print(f"[VPN] connect không ra net (state={state()}) -> thử lại "
                  f"{attempt}/{tries}")
        _b_disconnect(30)
        wait_state("Disconnected", 15)
        time.sleep(0.6)
    ip = _connect_once(target, wait)
    if ip and avoid_ip and ip == avoid_ip:
        print(f"[VPN] tunnel rò: IP ra = IP nhà ({ip}) -> FAIL")
        _b_disconnect(30)
        wait_state("Disconnected", 15)
        return False
    return bool(ip)


def reconnect(target: str | None = None, avoid_ip: str | None = None,
              wait: float = 75.0) -> bool:
    if _BACKEND == "none":
        return bool(public_ip(1))
    _b_disconnect(30)
    wait_state("Disconnected", 20)
    time.sleep(0.5)
    return connect(target, wait=wait, tries=2, avoid_ip=avoid_ip)


def disconnect() -> None:
    if _BACKEND == "none":
        return
    _b_disconnect(30)
    wait_state("Disconnected", 20)


def ensure(target: str | None = None, wait: float = 60.0) -> bool:
    if _BACKEND == "none":
        return bool(public_ip(1))
    st = state()
    if st == "Connected" and online(3):
        return True
    if st in NETLOCK_TIMEOUT:
        wait_state("Connected", 10)
        if state() == "Connected" and online(2):
            return True
    print(f"[VPN] ensure: state={st} -> connect lại")
    return connect(target, wait=wait, tries=1)


def prepare() -> dict:
    info = {"background": False, "netlock_before": "", "netlock_off": False,
            "state_before": state().lower(), "region_before": region(),
            "split_before": False, "backend": _BACKEND}
    if _BACKEND == "none":
        return info
    if _BACKEND == "expressvpn":
        ctl("background", "enable", timeout=30)
        info["background"] = True
    if split_on():
        info["split_before"] = True
        _b_set_split(False, 30)
        if split_on():
            print("[VPN] CẢNH BÁO: split tunnel vẫn BẬT (cần admin) -> tunnel "
                  f"có thể rò ra IP nhà. Chạy: {_FIX_SPLIT}")
        else:
            print("[VPN] split tunnel đã tắt (tránh tunnel rò)")
    before = networklock()
    info["netlock_before"] = before
    if before == "true":
        info["netlock_off"] = set_networklock(False)
        print("[VPN] Network Lock đang BẬT -> tắt tạm thời (tránh mất mạng "
              "khi tool reconnect)")
    return info


def restore(info: dict | None) -> None:
    was_off = bool(info and info.get("state_before", "").startswith("disconnect"))
    if was_off:
        try:
            disconnect()
            print("[VPN] đã tắt VPN (trả về trạng thái trước reg)")
        except Exception as e:
            print(f"[VPN] không tắt được VPN: {type(e).__name__}")
    else:
        ok = ensure()
        if not ok:
            print("[VPN] cảnh báo: không khôi phục được kết nối")
    if info and info.get("netlock_before") == "true":
        if networklock() != "true":
            set_networklock(True)
            print("[VPN] đã bật lại Network Lock")

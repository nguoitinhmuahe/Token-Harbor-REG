from __future__ import annotations

import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)


def _backend() -> str:
    try:
        import vpn
        return vpn.backend()
    except Exception:
        return "none"


BACKEND = "expressvpn" if sys.platform.startswith("win") else _backend()

if sys.platform.startswith("win"):
    CTL = ((os.environ.get("EXPRESSVPNCTL") or "").strip()
           or r"C:\Program Files\ExpressVPN\expressvpnctl.exe")
else:
    CTL = ((os.environ.get("EXPRESSVPNCTL") or "").strip()
           or (shutil.which("expressvpnctl") or ""))

NORD = shutil.which("nordvpn") or ""

KEEP = ("python.exe", "pythonw.exe", "camoufox.exe", "expressvpn", "lightway")
if os.name != "nt":
    KEEP = KEEP + ("python", "python3", "nordvpn", "tailscaled")
BYPASS_DEFAULT = (
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe",
    "Code.exe", "Code - Insiders.exe", "devenv.exe", "pycharm64.exe",
    "discord.exe", "slack.exe", "Spotify.exe", "Telegram.exe", "zalo.exe",
    "OneDrive.exe", "Dropbox.exe", "steam.exe", "explorer.exe",
)

UNSUPPORTED = ("  backend nay khong ho tro app rules (chi routing on/off)")


def _run(argv: list[str], timeout: float = 60.0) -> str:
    kw = {}
    if os.name == "nt":
        kw["creationflags"] = 0x08000000
    else:
        env = dict(os.environ)
        env["LC_ALL"] = "C"
        env["LANG"] = "C"
        kw["env"] = env
    try:
        p = subprocess.run(argv, capture_output=True, text=True,
                           timeout=timeout, **kw)
        return (p.stdout or "") + (p.stderr or "")
    except Exception as e:
        return f"<ctl error: {e}>"


def ctl(*args: str, timeout: float = 60.0) -> str:
    if not CTL:
        return ""
    return _run([CTL, *args], timeout).strip()


def _nord(*args: str, timeout: float = 60.0) -> str:
    if not NORD:
        return ""
    return _run([NORD, *args], timeout)


def _nord_field(out: str, key: str) -> str:
    key = key.lower()
    for line in out.splitlines():
        k, sep, value = line.partition(":")
        if sep and k.strip().lower() == key:
            return value.strip()
    return ""


def split_on() -> bool:
    if BACKEND == "nordvpn":
        return _nord_field(_nord("status", timeout=20), "Routing").lower() == "enabled"
    return ctl("get", "splittunnel").strip().lower().startswith("true")


def _set_split(on: bool) -> str:
    if BACKEND == "nordvpn":
        return _nord("set", "routing", "on" if on else "off").strip()
    return ctl("set", "splittunnel", "true" if on else "false")


def rules() -> list[str]:
    if BACKEND != "expressvpn":
        return ""
    out = ctl("get", "split-app")
    out = out.strip().strip("[]")
    return [r.strip() for r in out.replace("\n", ",").split(",") if r.strip()]


def add_bypass(path: str) -> str:
    if BACKEND != "expressvpn":
        print(UNSUPPORTED)
        return ""
    return ctl("set", "split-app", f"bypass:{path}")


def remove(path: str) -> str:
    if BACKEND != "expressvpn":
        print(UNSUPPORTED)
        return ""
    return ctl("set", "split-app", f"remove:{path}")


def running_paths() -> dict[str, str]:
    if os.name == "nt":
        ps = ("Get-Process -ErrorAction SilentlyContinue | "
              "Where-Object { $_.Path } | "
              "Select-Object -Property ProcessName,Path | "
              "ForEach-Object { $_.ProcessName + '|' + $_.Path }")
        out_text = _run(["powershell", "-NoProfile", "-Command", ps], 60)
        out = {}
        for line in out_text.splitlines():
            line = line.strip()
            if "|" in line:
                name, path = line.split("|", 1)
                out.setdefault(name.strip().lower(), path.strip())
        return out
    out_text = _run(["ps", "-axo", "comm="], 60)
    out = {}
    for line in out_text.splitlines():
        path = line.strip()
        if not path or path.startswith("<ctl error"):
            continue
        out.setdefault(os.path.basename(path).lower(), path)
    return out


def enabled_split():
    cur = split_on()
    if not cur:
        print("  splittunnel: dang TAT -> bat len")
        print("  " + _set_split(True))
    return True


def _unsupported() -> int:
    print(f"split tunnel khong kha dung tren backend nay ({BACKEND})")
    print("  backend nay chi co routing, khong co app rules.")
    return 0


def main() -> int:
    args = sys.argv[1:]
    cmd = (args[0] if args else "status").lower()

    if cmd == "keep":
        print("\n".join(KEEP))
        return 0

    if BACKEND not in ("expressvpn", "nordvpn"):
        return _unsupported()

    if cmd == "status":
        if BACKEND == "nordvpn":
            print(f"routing       : {'BAT' if split_on() else 'TAT'}")
            print("rules         : khong ho tro tren NordVPN (chi routing on/off)")
            print(f"keep (luon VPN): {', '.join(KEEP)}")
            return 0
        print(f"splittunnel   : {ctl('get', 'splittunnel')}")
        rs = rules()
        print(f"rules ({len(rs)}):")
        for r in rs:
            print("   ", r)
        print(f"keep (luon VPN): {', '.join(KEEP)}")
        return 0

    if cmd == "on":
        print(_set_split(True))
        print(_nord("connect") if BACKEND == "nordvpn" else ctl("connect"))
        return 0

    if cmd == "off":
        print(_set_split(False))
        return 0

    if cmd == "add":
        if len(args) < 2:
            print("usage: add <path.exe>")
            return 2
        print(add_bypass(args[1]))
        if BACKEND == "expressvpn":
            print(ctl("connect"))
        return 0

    if cmd == "remove":
        if len(args) < 2:
            print("usage: remove <path>")
            return 2
        print(remove(args[1]))
        return 0

    if cmd == "auto":
        enabled_split()
        have = running_paths()
        print(f"app dang chay: {len(have)}")
        if BACKEND != "expressvpn":
            print(UNSUPPORTED)
            print(_nord("connect"))
            print("xong. kiem tra: python split_tunnel.py status")
            return 0
        cur = " ".join(rules()).lower()
        added = 0
        for name in BYPASS_DEFAULT:
            path = have.get(name)
            if not path:
                continue
            if any(k in name for k in KEEP):
                continue
            if path.lower() in cur:
                continue
            print(f"  bypass {name}: {ctl('set', 'split-app', f'bypass:{path}')}")
            added += 1
        for name, path in have.items():
            if any(name.startswith(k.split('.')[0]) for k in ("python", "camoufox")):
                if path.lower() in cur:
                    print(f"  !! {name} dang bi bypass -> go rule: "
                          f"{ctl('set', 'split-app', f'remove:{path}')}")
        print(f"them {added} rule. ap dung (reconnect)...")
        print(ctl("connect"))
        print("xong. kiem tra: python split_tunnel.py status")
        return 0

    print("split_tunnel.py status|auto|on|off|keep|add <path.exe>|remove <path>")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

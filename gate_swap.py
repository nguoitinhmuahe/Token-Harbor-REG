
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
FRONT = os.environ.get("FRONT_PORT") or "20130"
BACKENDS = [p.strip() for p in (os.environ.get("FRONT_BACKENDS") or "20140,20141").split(",")
            if p.strip()]
NAMES = ["a", "b", "c", "d"][:len(BACKENDS)]
PY = sys.executable or "python"
RESTART = "--restart" in sys.argv


def http_json(url: str, timeout: float = 5.0):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8", "replace"))
    except Exception:
        return None


def port_holder(port: str):
    ps = (f"Get-NetTCPConnection -State Listen -LocalPort {port} "
          "-ErrorAction SilentlyContinue | Select-Object -ExpandProperty "
          "OwningProcess -Unique")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps],
                       capture_output=True, text=True, timeout=30)
    return [int(x) for x in (r.stdout or "").split() if x.strip().isdigit()]


def kill(pid: int) -> None:
    subprocess.run(["powershell", "-NoProfile", "-Command",
                    f"Stop-Process -Id {pid} -Force -ErrorAction SilentlyContinue"],
                   capture_output=True, timeout=30)


def start_backend(port: str) -> None:
    env = dict(os.environ)
    env.update({
        "GATE_PORT": port,
        "GATE_KEYPOOL": "1",
        "GATE_POOL_PREFIX": "a",
        "GATE_POOL_UP": "https://tokenharbor.ai",
        "GATE_VPN": "1",
        "GATE_LOG": os.path.join("logs", f"gate_{port}.log"),
    })
    _gf = "gate.py" if os.path.exists(os.path.join(HERE, "gate.py")) else "nine_gate.py"
    subprocess.Popen([PY, "-u", os.path.join(HERE, _gf)], cwd=HERE, env=env,
                     creationflags=0x00000008 | 0x00000200,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     stdin=subprocess.DEVNULL)


def chat_ok(port: str, tries: int = 3) -> bool:
    body = json.dumps({"model": "a/deepseek-v4.1-flash:free", "max_tokens": 1,
                       "messages": [{"role": "user", "content": "hi"}]}).encode()
    for _ in range(tries):
        req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/chat/completions",
                                     data=body, headers={"content-type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                if r.status == 200:
                    return True
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                return True
        except Exception:
            pass
        time.sleep(2)
    return False


def front_state():
    return http_json(f"http://127.0.0.1:{FRONT}/front/state")


def main() -> int:
    st = front_state()
    if not st:
        print("[swap] front is not answering - start it first (handover.py)")
        return 2
    active = st["active_name"]
    idle_i = [i for i, n in enumerate(NAMES) if n != active]
    if not idle_i:
        print("[swap] need at least two backends")
        return 2
    idle = NAMES[idle_i[0]]
    idle_port = BACKENDS[idle_i[0]]
    old_port = BACKENDS[NAMES.index(active)]
    print(f"[swap] active={active}:{old_port}  idle={idle}:{idle_port}")

    holders = port_holder(idle_port)
    if holders and not RESTART:
        print(f"[swap] idle backend already running (pid={holders}) - reusing it")
    else:
        for pid in holders:
            print(f"[swap] stopping idle backend pid={pid} for a clean start")
            kill(pid)
        start_backend(idle_port)
        ok = False
        for _ in range(30):
            time.sleep(1)
            if http_json(f"http://127.0.0.1:{idle_port}/gate/stats", timeout=2):
                ok = True
                break
        if not ok:
            print("[swap] new backend did not come up -> aborting, live one untouched")
            return 1

    if not chat_ok(idle_port):
        print("[swap] new backend not serving -> aborting, live one untouched")
        return 1

    r = subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"(Invoke-WebRequest -Uri http://127.0.0.1:{FRONT}/front/switch "
                        f"-Method POST -Body '{{\"to\":\"{idle}\"}}' -UseBasicParsing).Content"],
                       capture_output=True, text=True, timeout=60)
    print("[swap] switch ->", (r.stdout or r.stderr or "").strip()[:120])

    st2 = front_state() or {}
    if st2.get("active_name") != idle:
        print("[swap] switch did not take effect; leaving both backends running")
        return 1

    for _ in range(3):
        if not chat_ok(FRONT):
            print("[swap] traffic check through the front failed; rolling back")
            subprocess.run(["powershell", "-NoProfile", "-Command",
                            f"(Invoke-WebRequest -Uri http://127.0.0.1:{FRONT}/front/switch "
                            f"-Method POST -Body '{{\"to\":\"{active}\"}}' -UseBasicParsing).Content"],
                           capture_output=True, timeout=60)
            return 1
    for pid in port_holder(old_port):
        print(f"[swap] stopping old backend pid={pid} ({active}:{old_port})")
        kill(pid)
    print(f"[swap] done: {idle} is live, {active} stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

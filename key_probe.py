from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import ssl
import subprocess
import sys
import time
import http.client

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

HOST = "tokenharbor.ai"
MODELS = ("deepseek-v4.1-flash:free", "deepseek-v4-flash:free")
CNW = 0x08000000 if os.name == "nt" else 0


def kid(key: str) -> str:
    return hashlib.sha1(key.encode()).hexdigest()[:10]


def vpn_src() -> str:
    iface = (os.environ.get("VPNPROXY_IFACE") or "ExpressVPN").strip()
    if os.environ.get("PROBE_NO_VPN"):
        return ""
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "(Get-NetIPAddress -InterfaceAlias '%s' -AddressFamily IPv4 "
             "-ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress" % iface],
            capture_output=True, text=True, timeout=10,
            creationflags=CNW).stdout.strip()
        if re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", out):
            return out
    except Exception:
        pass
    return ""


def read_keys(paths) -> list:
    out = []
    seen = set()
    for p in paths:
        try:
            with open(p, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    m = re.search(r"thk[A-Za-z0-9_\-]{15,}", line)
                    k = m.group(0) if m else line
                    if k and k not in seen:
                        seen.add(k)
                        out.append(k)
        except OSError:
            continue
    return out


def classify(body: str, status: int) -> str:
    low = body.lower()
    if status == 200:
        return "alive"
    if "free_tier_limit_reached" in low or "free allowance" in low:
        return "cut"
    if "sharing this network" in low or "network rate limit" in low:
        return "netlimit"
    if status in (401, 403):
        return "invalid"
    if status == 429:
        return "rate"
    return "http%d" % status


def probe(key: str, src: str, model: str, timeout: float = 25.0) -> tuple:
    ctx = ssl.create_default_context()
    payload = json.dumps({"model": model, "max_tokens": 2,
                          "messages": [{"role": "user", "content": "hi"}]})
    c = http.client.HTTPSConnection(HOST, 443, timeout=timeout, context=ctx,
                                    source_address=(src, 0) if src else None)
    try:
        c.request("POST", "/v1/chat/completions", body=payload,
                  headers={"Authorization": "Bearer " + key,
                           "Content-Type": "application/json",
                           "User-Agent": "Mozilla/5.0"})
        r = c.getresponse()
        body = r.read()[:900].decode("utf-8", "replace")
        return classify(body, r.status), body[:220]
    except Exception as e:
        return "exc" + type(e).__name__, ""
    finally:
        try:
            c.close()
        except Exception:
            pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="*", default=["alive_tokens.txt", "tokens.txt"])
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--model", default=MODELS[0])
    ap.add_argument("--out", default=os.path.join("soak_test", "probe_result.json"))
    ap.add_argument("--alive-out", default="")
    ap.add_argument("--sleep", type=float, default=1.2)
    args = ap.parse_args()

    src = vpn_src()
    keys = read_keys(args.files)
    if args.limit:
        keys = keys[:args.limit]
    print("probe %d key(s) via src %s model %s" % (len(keys), src or "default", args.model))
    res = {}
    counts = {}
    t0 = time.time()
    for i, key in enumerate(keys, 1):
        status, body = probe(key, src, args.model)
        res[kid(key)] = {"status": status, "body": body}
        counts[status] = counts.get(status, 0) + 1
        if i % 10 == 0 or i == len(keys):
            print("  %d/%d %s" % (i, len(keys), counts))
        time.sleep(args.sleep)
    out = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "src": src, "model": args.model,
           "counts": counts, "keys": res}
    try:
        os.makedirs(os.path.dirname(args.out) or ".", exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)
        print("wrote", args.out)
    except OSError as e:
        print("write fail", type(e).__name__)
    if args.alive_out:
        alive = [k for k in keys if res[kid(k)]["status"] == "alive"]
        try:
            with open(args.alive_out, "w", encoding="utf-8") as f:
                for k in alive:
                    f.write(k + "\n")
            print("wrote %s (%d alive)" % (args.alive_out, len(alive)))
        except OSError as e:
            print("alive write fail", type(e).__name__)
    print("done %d key(s) in %.0fs %s" % (len(keys), time.time() - t0, counts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

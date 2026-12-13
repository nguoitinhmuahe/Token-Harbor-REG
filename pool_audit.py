from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PY = os.environ.get("REG_PY") or r"C:\Users\trant\AppData\Local\Programs\Python\Python311\python.exe"
OUT = os.path.join(HERE, "soak_test", "audit")
DEAD = os.path.join(HERE, "soak_test", "dead_tokens.txt")
FILES = ("alive_tokens.txt", "tokens.txt")


def kid(k: str) -> str:
    return hashlib.sha1(k.encode()).hexdigest()[:10]


def log(msg: str) -> None:
    line = "%s %s" % (time.strftime("%H:%M:%S"), msg)
    print(line, flush=True)
    try:
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, "audit.log"), "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d ") + line + "\n")
    except OSError:
        pass


def read_keys(name: str) -> list:
    try:
        with open(os.path.join(HERE, name), "r", encoding="utf-8",
                  errors="replace") as f:
            return [l.strip() for l in f if l.strip()]
    except OSError:
        return []


def probe(keys: list, tag: str) -> dict:
    if not keys:
        return {}
    os.makedirs(OUT, exist_ok=True)
    kf = os.path.join(OUT, "keys_%s.txt" % tag)
    with open(kf, "w", encoding="utf-8") as f:
        for k in keys:
            f.write(k + "\n")
    out = os.path.join(OUT, "probe_%s.json" % tag)
    subprocess.run([PY, "-u", "key_probe.py", kf, "--out", out, "--sleep", "0.25"],
                   cwd=HERE, capture_output=True, text=True, timeout=1800)
    try:
        with open(out, "r", encoding="utf-8") as f:
            return (json.load(f).get("keys") or {})
    except (OSError, json.JSONDecodeError):
        return {}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--keep-empty", action="store_true")
    args = ap.parse_args()
    stamp = time.strftime("%Y%m%d_%H%M%S")
    os.makedirs(OUT, exist_ok=True)
    summary = {}
    for name in FILES:
        keys = read_keys(name)
        if not keys:
            summary[name] = {"total": 0, "alive": 0, "cut": 0}
            continue
        d = probe(keys, "%s_%s" % (name.replace(".txt", ""), stamp))
        alive = [k for k in keys if d.get(kid(k), {}).get("status") == "alive"]
        cut = [k for k in keys if d.get(kid(k), {}).get("status") != "alive"]
        shutil.copy2(os.path.join(HERE, name),
                     os.path.join(HERE, "backups", "%s_%s.bak" % (name, stamp)))
        if alive or args.keep_empty:
            with open(os.path.join(HERE, name), "w", encoding="utf-8") as f:
                for k in alive:
                    f.write(k + "\n")
        with open(DEAD, "a", encoding="utf-8") as f:
            for k in cut:
                f.write(k + "\n")
        summary[name] = {"total": len(keys), "alive": len(alive), "cut": len(cut)}
        log("%s: %d key -> %d alive, %d quarantined" % (name, len(keys), len(alive), len(cut)))
    rec = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "files": summary}
    with open(os.path.join(OUT, "report.jsonl"), "a", encoding="utf-8") as f:
        f.write(json.dumps(rec) + "\n")
    log("audit done %s" % summary)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

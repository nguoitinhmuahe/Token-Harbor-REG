from __future__ import annotations

import os
import re
import socket
import socketserver
import subprocess
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("VPNPROXY_PORT") or 21200)
IFACE = (os.environ.get("VPNPROXY_IFACE") or "ExpressVPN").strip()
LOG_FILE = os.path.join(HERE, "logs", "vpnproxy.log")
CNW = 0x08000000 if os.name == "nt" else 0

_src = {"ip": "", "at": 0.0}
_lock = threading.Lock()
_hits = {"n": 0}


def log(msg: str) -> None:
    line = "%s %s" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def vpn_src() -> str:
    now = time.monotonic()
    with _lock:
        if now - _src["at"] < 15.0:
            return _src["ip"]
        _src["at"] = now
    ip = ""
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-Command",
             "(Get-NetIPAddress -InterfaceAlias '%s' -AddressFamily IPv4 "
             "-ErrorAction SilentlyContinue | Select-Object -First 1).IPAddress" % IFACE],
            capture_output=True, text=True, timeout=10,
            creationflags=CNW).stdout.strip()
        if re.fullmatch(r"\d{1,3}(\.\d{1,3}){3}", out):
            ip = out
    except Exception:
        ip = ""
    with _lock:
        _src["ip"] = ip
    return ip


def dial(host: str, port: int, timeout: float = 25.0):
    src = vpn_src()
    last = None
    for _ in range(2):
        try:
            if src:
                return socket.create_connection((host, port), timeout,
                                                source_address=(src, 0))
            return socket.create_connection((host, port), timeout)
        except OSError as e:
            last = e
            src = ""
    raise last or OSError("dial failed")


def pump(a: socket.socket, b: socket.socket) -> None:
    try:
        while True:
            data = a.recv(65536)
            if not data:
                break
            b.sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


class Handler(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        self.request.settimeout(30)
        head = b""
        try:
            while b"\r\n\r\n" not in head and len(head) < 65536:
                chunk = self.request.recv(4096)
                if not chunk:
                    return
                head += chunk
        except OSError:
            return
        if not head:
            return
        try:
            line = head.split(b"\r\n", 1)[0].decode("latin-1")
            method, target, _ = line.split(" ", 2)
        except ValueError:
            return
        if method.upper() == "CONNECT":
            host, _, port = target.partition(":")
            try:
                upstream = dial(host, int(port or 443))
            except OSError as e:
                log("CONNECT %s fail %s" % (target, type(e).__name__))
                try:
                    self.request.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
                except OSError:
                    pass
                return
            _hits["n"] += 1
            log("CONNECT %s -> src %s (#%d)" % (target, vpn_src() or "default", _hits["n"]))
            try:
                self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
            except OSError:
                upstream.close()
                return
            t = threading.Thread(target=pump, args=(upstream, self.request), daemon=True)
            t.start()
            pump(self.request, upstream)
            return
        try:
            url = target
            if url.startswith("http://"):
                rest2 = url[7:]
                host, _, tail = rest2.partition("/")
                path = "/" + tail
            else:
                return
            h2, _, p2 = host.partition(":")
            upstream = dial(h2, int(p2 or 80))
        except OSError as e:
            log("%s %s fail %s" % (method, target, type(e).__name__))
            try:
                self.request.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            except OSError:
                pass
            return
        _hits["n"] += 1
        try:
            head_rest = head.split(b"\r\n", 1)[1]
            upstream.sendall(("%s %s HTTP/1.1\r\n" % (method, path)).encode() + head_rest)
            parts = head.split(b"\r\n\r\n", 1)
            if len(parts) == 2 and parts[1]:
                upstream.sendall(parts[1])
        except (OSError, IndexError):
            upstream.close()
            return
        t = threading.Thread(target=pump, args=(upstream, self.request), daemon=True)
        t.start()
        pump(self.request, upstream)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 128


def main() -> int:
    srv = Server(("127.0.0.1", PORT), Handler)
    log("vpnproxy up: 127.0.0.1:%d via %s (src %s)" % (PORT, IFACE, vpn_src() or "default"))
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

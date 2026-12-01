"""Exercise the browser_hang recovery path without running a full register.

1. healthy server -> _open_page must return a page quickly
2. wedged server (SIGSTOP the browser) -> _open_page must restart it and
   still return a page instead of burning the open timeout and failing
3. killed browser (SIGKILL) -> same
4. wedged server with 5 concurrent accounts -> all succeed, exactly one
   restart (not one per account)
5. page-level hang only -> no restart, the account falls back to a private
   browser and the other contexts keep running

Run from the repo root:  .venv/bin/python scripts/test_fox_recovery.py
"""

import asyncio
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import main  # noqa: E402


def browser_pids() -> list[int]:
    try:
        out = subprocess.run(["pgrep", "-f", "Camoufox.app"],
                             capture_output=True, text=True).stdout
    except OSError:
        return []
    pids = []
    for line in out.split():
        try:
            pid = int(line)
        except ValueError:
            continue
        if pid != os.getpid():
            pids.append(pid)
    return pids


def signal_all(sig: int) -> int:
    n = 0
    for pid in browser_pids():
        try:
            os.kill(pid, sig)
            n += 1
        except OSError:
            pass
    return n


async def open_and_close(tag: str) -> None:
    t0 = time.monotonic()
    opened = await asyncio.wait_for(main._open_page(tag, None, None, None), 120)
    took = time.monotonic() - t0
    if opened is None:
        raise SystemExit(f"FAIL {tag}: _open_page returned None after {took:.1f}s")
    browser, ctx, page = opened
    url = await asyncio.wait_for(page.evaluate("() => location.href"), 15)
    print(f"OK   {tag}: page {url!r} in {took:.1f}s")
    await asyncio.wait_for(ctx.close(), 15)
    await asyncio.wait_for(browser.close(), 15)


class _Wrap:
    """Attribute-forwarding stand-in that overrides a few members."""

    def __init__(self, obj, **overrides):
        self._o = obj
        self.__dict__.update(overrides)

    def __getattr__(self, name):
        return getattr(self._o, name)


async def page_level_hang() -> None:
    """Only the account's page hangs; the server still answers probes. The
    account must go private without costing anyone else's context."""
    real = main.open_browser
    armed = {"n": 1}

    async def hook(headless, use_shared=True, require_shared=False):
        br = await real(headless, use_shared=use_shared,
                        require_shared=require_shared)
        if not use_shared or not armed["n"]:
            return br

        def slow_context(**kw):
            async def ctx():
                c = await br.new_context(**kw)

                async def np():
                    armed["n"] -= 1
                    await asyncio.sleep(999)
                return _Wrap(c, new_page=np)
            return ctx()
        return _Wrap(br, new_context=slow_context)

    def server_pid():
        try:
            return json.loads(Path(main.FOX_WS_FILE).read_text())["pid"]
        except Exception:
            return None

    gen0, pid0 = main._FOX_GEN, server_pid()
    if pid0 is None:
        raise SystemExit("FAIL page-hang: no shared server to hang")
    main.open_browser = hook
    try:
        t0 = time.monotonic()
        opened = await asyncio.wait_for(
            main._open_page("page-hang", None, None, None), 120)
        took = time.monotonic() - t0
        if opened is None:
            raise SystemExit("FAIL page-hang: _open_page returned None")
        browser, ctx, page = opened
        if main._FOX_GEN != gen0:
            raise SystemExit("FAIL page-hang: server was restarted for a "
                             "page-level hang")
        if server_pid() != pid0:
            raise SystemExit("FAIL page-hang: shared server process replaced")
        url = await asyncio.wait_for(page.evaluate("() => location.href"), 15)
        print(f"OK   page-hang: private fallback {url!r} in {took:.1f}s, "
              f"no restart")
        await asyncio.wait_for(ctx.close(), 15)
        await asyncio.wait_for(browser.close(), 15)
    finally:
        main.open_browser = real


async def run() -> None:
    if not await asyncio.to_thread(main.ensure_foxserve, True, 90.0):
        raise SystemExit("FAIL: foxserve did not come up")
    if not await main._fox_probe():
        print("-- existing server is wedged; recovering")
        if not await main._fox_healthy(main.chromedrv.shared_gen()):
            raise SystemExit("FAIL: could not recover the existing server")

    await open_and_close("healthy")

    stopped = signal_all(signal.SIGSTOP)
    print(f"-- wedged {stopped} browser processes")
    if not stopped:
        raise SystemExit("FAIL: no browser process found to wedge")
    await open_and_close("wedged")
    signal_all(signal.SIGCONT)

    killed = signal_all(signal.SIGKILL)
    print(f"-- killed {killed} browser processes")
    if not killed:
        raise SystemExit("FAIL: no browser process found to kill")
    await open_and_close("killed")

    stopped = signal_all(signal.SIGSTOP)
    print(f"-- wedged {stopped} browser processes, opening 5 accounts at once")
    gen0 = main._FOX_GEN
    await asyncio.gather(*(open_and_close(f"concurrent-{i}") for i in range(5)))
    signal_all(signal.SIGCONT)
    restarts = main._FOX_GEN - gen0
    print(f"-- {restarts} restart(s) for 5 concurrent accounts")
    if restarts != 1:
        raise SystemExit(f"FAIL: expected 1 restart, got {restarts}")

    await page_level_hang()

    print("PASS")
    await main.release_shared()


asyncio.run(run())

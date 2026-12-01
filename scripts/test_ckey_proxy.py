"""Unit checks for the ckey.vn rotating-proxy client (no network)."""
import json
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ckeyproxy  # noqa: E402

REAL_FETCH = ckeyproxy.fetch


def session(server="http://10.0.0.1:8000", ttl=600, used=1):
    return {"server": server, "username": "u", "password": "p", "ip": "10.0.0.1",
            "carrier": "viettel", "location": "HaNoi1",
            "expires": time.time() + ttl, "ttl": ttl, "used": used}


class CkeyProxyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        ckeyproxy.STATE_FILE = os.path.join(self.tmp, "session.json")
        ckeyproxy.CONFIG_FILE = os.path.join(self.tmp, "conf.json")
        ckeyproxy._session.clear()
        ckeyproxy._cooldowns.clear()
        ckeyproxy._state["next"] = 0
        os.environ.pop("REG_PROXY_KEYS", None)
        os.environ.pop("REG_PROXY_KEY", None)
        self.calls = []

        def stub():
            self.calls.append(time.time())
            return self.reply.pop(0) if self.reply else (None, 0)

        self.reply = []
        ckeyproxy.fetch = stub

    def test_split_rejects_junk(self):
        self.assertEqual(ckeyproxy._split("1.2.3.4:8080:u:p"), ("1.2.3.4", 8080, "u", "p"))
        with self.assertRaises(ValueError):
            ckeyproxy._split("1.2.3.4:notaport:u:p")

    def test_ttl_parsing_and_bounds(self):
        self.assertEqual(ckeyproxy._ttl("proxy nay se die sau 1777s"), 1777)
        self.assertEqual(ckeyproxy._ttl("khong co gi"), ckeyproxy.TTL_DEFAULT)
        self.assertEqual(ckeyproxy._ttl("con 5s"), ckeyproxy.TTL_MIN)

    def test_reuses_session_until_per_ip_then_rotates(self):
        ckeyproxy._session.update(session(used=0))
        for _ in range(3):
            self.assertEqual(ckeyproxy.pick(per_ip=3)["server"], "http://10.0.0.1:8000")
        self.assertEqual(self.calls, [])
        ckeyproxy._session["cooldown_until"] = time.time() - 1
        self.reply.append((session("http://10.0.0.2:9000", used=0), 0))
        self.assertEqual(ckeyproxy.pick(per_ip=3)["server"], "http://10.0.0.2:9000")
        self.assertEqual(len(self.calls), 1)

    def test_cooldown_refusal_keeps_the_live_session(self):
        ckeyproxy._session.update(session(used=99))
        ckeyproxy._session["cooldown_until"] = time.time() - 1
        self.reply.append((None, 51))
        got = ckeyproxy.pick(per_ip=1)
        self.assertEqual(got["server"], "http://10.0.0.1:8000")
        self.assertGreater(ckeyproxy._session["cooldown_until"], time.time() + 40)
        # A dead session with no replacement is reported, not faked.
        ckeyproxy._session.update(session(ttl=-5, used=9))
        self.reply.append((None, 0))
        self.assertIsNone(ckeyproxy.pick(per_ip=1))

    def test_session_survives_a_process_restart(self):
        ckeyproxy._session.update(session("http://10.0.0.9:1", ttl=300))
        ckeyproxy._save_state()
        ckeyproxy._session.clear()
        ckeyproxy._session.update(ckeyproxy._load_state())
        self.assertEqual(ckeyproxy._session["server"], "http://10.0.0.9:1")
        with open(ckeyproxy.STATE_FILE) as f:
            self.assertEqual(json.load(f)["session"]["ip"], "10.0.0.1")
        # Expired state is dropped instead of being reused.
        ckeyproxy._session.update(session(ttl=-1))
        ckeyproxy._save_state()
        self.assertEqual(ckeyproxy._load_state(), {})

    def test_rotates_to_the_next_key_when_one_is_pinned(self):
        ckeyproxy._conf = lambda: (["k0", "k1"], "random", "0", "")
        seen = []

        def one(key, *a):
            seen.append(key)
            if key == "k0":
                return None, 55          # "Con 55s moi co the doi proxy"
            return session("http://10.0.0.5:1"), 0

        ckeyproxy._fetch_one = one
        got, wait = REAL_FETCH()
        self.assertEqual(seen, ["k0", "k1"])
        self.assertEqual(got["server"], "http://10.0.0.5:1")
        self.assertEqual(wait, 0)
        self.assertGreater(ckeyproxy._cooldowns["0"], time.time() + 50)  # pinned key waits
        self.assertGreater(ckeyproxy._cooldowns["1"], time.time() + 50)  # just used
        # Every key is cooling down -> no session, and the wait is honest.
        ckeyproxy._fetch_one = lambda *a: self.fail("no key should be asked")
        got, wait = REAL_FETCH()
        self.assertIsNone(got)
        self.assertGreater(wait, 0)

    def test_invalidate_drops_the_session(self):
        ckeyproxy._session.update(session())
        ckeyproxy._save_state()
        ckeyproxy.invalidate()
        self.assertEqual(ckeyproxy._session, {})
        ckeyproxy._session.update(ckeyproxy._load_state())
        self.assertEqual(ckeyproxy._session, {})

    def test_playwright_descriptor(self):
        self.assertEqual(ckeyproxy.playwright({"server": "http://x:1"}),
                         {"server": "http://x:1"})
        self.assertEqual(
            ckeyproxy.playwright({"server": "http://x:1", "username": "u", "password": "p"}),
            {"server": "http://x:1", "username": "u", "password": "p"})

    def test_locale_tz_maps_vietnam(self):
        class R:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return json.dumps({"success": True, "country_code": "VN",
                                   "timezone": {"id": "Asia/Ho_Chi_Minh"}}).encode()

        real = ckeyproxy.urllib.request.urlopen
        ckeyproxy.urllib.request.urlopen = lambda *a, **k: R()
        try:
            self.assertEqual(ckeyproxy.locale_tz("1.2.3.4"),
                             ("vi-VN", "Asia/Ho_Chi_Minh"))
        finally:
            ckeyproxy.urllib.request.urlopen = real


if __name__ == "__main__":
    unittest.main(verbosity=2)

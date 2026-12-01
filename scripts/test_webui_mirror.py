"""Unit checks for the panel's mirror of a CLI-started batch (no server)."""
import os
import sys
import tempfile
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import webui  # noqa: E402


class MirrorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        webui.LOG_DIR = self.tmp
        self.r = webui.Runner()

    def write(self, name, text, age=0.0):
        path = os.path.join(self.tmp, name)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        if age:
            t = time.time() - age
            os.utime(path, (t, t))
        return path

    def test_mirrors_a_cli_run_and_tracks_its_stats(self):
        self.write("engine_20260101_000000.log",
                   "20:00:00.000 INFO  [engine] --- engine start | net=ckey\n"
                   "20:00:01.000 INFO  [engine] [START] Total: 8 | Concurrent: 4\n"
                   "20:00:05.000 INFO  [engine] [DONE] abc | thk_live_x\n"
                   "20:00:06.000 INFO  [engine] [STAT] abc load=1s -> live\n"
                   "20:00:07.000 INFO  [engine] [BATCH] còn 6/8 (ckey, lần thử 3)\n")
        d = self.r.tail(0)
        self.assertTrue(d["external"])
        self.assertEqual(d["lines"][0].split(" | ")[0], "--- engine start")
        self.assertTrue(all(not ln.startswith("20:00") for ln in d["lines"]))
        self.assertEqual(d["lines"][3], "[STAT] abc load=1s -> live")
        st = self.r.state()
        self.assertTrue(st["external"])
        self.assertEqual((st["ok"], st["total"], st["remaining"]), (1, 8, 6))

    def test_ignores_the_prewarm_stub_and_follows_new_bytes(self):
        self.write("engine_20260101_000000.log",
                   "20:00:00.000 INFO  [engine] --- engine start | net=ckey\n",
                   age=10)
        stub = self.write("engine_20260101_010000.log",
                          "21:00:00.000 INFO  [engine] [FOX] dung lai server ws://x\n")
        os.utime(stub, None)  # newest by mtime, but it is not a run
        d = self.r.tail(0)
        self.assertIn("engine_20260101_000000.log", d["logfile"])
        seq = d["seq"]
        with open(os.path.join(self.tmp, "engine_20260101_000000.log"), "a") as f:
            f.write("20:00:09.000 INFO  [engine] [DONE] later | thk_live_y\n")
        d = self.r.tail(seq)
        self.assertEqual(d["lines"], ["[DONE] later | thk_live_y"])
        self.assertEqual(len(self.r.tail(0)["lines"]), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
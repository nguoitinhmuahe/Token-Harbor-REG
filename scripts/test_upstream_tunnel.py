"""Offline recovery checks: python3 scripts/test_upstream_tunnel.py."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).with_name('upstream-tunnel.sh')

MOCK = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
root = pathlib.Path(os.environ['MOCK_ROOT'])
name = pathlib.Path(sys.argv[0]).name
args = sys.argv[1:]
if name == 'pgrep':
    if not (root / 'stopped').exists(): print('98765')
    else: sys.exit(1)
elif name == 'lsof':
    print('p98765\nf1\nn' + str(root / ('alternate.log' if os.environ.get('ALTERNATE_LOG') else 'cf.log')))
elif name == 'ps':
    print('cloudflared tunnel --url http://127.0.0.1:20128 --no-autoupdate --protocol http2')
elif name == 'cloudflared':
    (root / 'started').touch()
    print('https://new.trycloudflare.com', flush=True)
elif name == 'curl':
    assert not any('test-secret' in a or 'test-key' in a for a in args)
    out = pathlib.Path(args[args.index('-o') + 1])
    if '-X' in args:
        payload = json.loads(pathlib.Path(args[args.index('--data-binary')+1][1:]).read_text())
        (root / 'posted.json').write_text(json.dumps(payload))
        if os.environ.get('FAIL_INGEST'): sys.exit(22)
        out.write_text(json.dumps({'ok': True, 'inserted': 0, 'updated': 2}))
    else:
        header = pathlib.Path(args[args.index('-H')+1][1:]).read_text()
        assert header == 'Authorization: Bearer test-key-1\n'
        mode = os.environ.get('MODE', 'healthy')
        if mode == '530':
            out.write_text('error 1033: tunnel not found'); print('530', end='')
        elif mode == '401':
            out.write_text('{"error": "unauthorized"}'); print('401', end='')
        elif mode == 'invalid':
            out.write_text('<html>not models</html>'); print('200', end='')
        else:
            out.write_text('{"data": []}'); print('200', end='')
'''


class RecoveryTest(unittest.TestCase):
    def run_recovery(self, mode='healthy', fail_ingest=False, dead=False, alternate=False):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bin_dir = root / 'bin'
            bin_dir.mkdir()
            for name in ('pgrep', 'ps', 'lsof', 'cloudflared', 'curl'):
                path = bin_dir / name
                path.write_text(MOCK)
                path.chmod(0o755)
            (root / '.env.production.local').write_text(
                'INGEST_SECRET="test-secret"\nUPSTREAM_API_KEYS="test-key-1,test-key-2"\n')
            state = root / 'state'
            state.write_text('https://old.trycloudflare.com/v1\n')
            log = root / 'cf.log'
            log.write_text('https://old.trycloudflare.com\n' +
                           ('Unauthorized: Tunnel not found\n' if dead else ''))
            if alternate:
                log.write_text('https://dead.trycloudflare.com\nUnauthorized: Tunnel not found\n')
                (root / 'alternate.log').write_text('https://healthy.trycloudflare.com\n')
            source = SCRIPT.read_text()
            source = source.replace('ROOT=$(cd "$(dirname "$0")/.." && pwd)', f'ROOT="{root}"')
            source = source.replace('LOG=/tmp/cf.log', f'LOG="{log}"')
            source = source.replace('STATE=/tmp/upstream_base', f'STATE="{state}"')
            source = source.replace("edge=$(python3 -c 'import socket;print(next(a[4][0] for a in socket.getaddrinfo(\"www.cloudflare.com\", 443, socket.AF_INET)))')", 'edge=127.0.0.1')
            # No real signaling, networking, sleeping, credentials, or live state.
            source = source.replace('set -euo pipefail', '''set -euo pipefail
sleep() { /bin/sleep 0.05; }
kill() {
  if [ "$1" = -0 ]; then return 1; fi
  [ "$1" = 98765 ] || return 1
  touch "$MOCK_ROOT/stopped"
}''')
            test_script = root / 'recovery.sh'
            test_script.write_text(source)
            env = dict(os.environ, PATH=str(bin_dir) + os.pathsep + os.environ['PATH'],
                       MOCK_ROOT=str(root), MODE=mode)
            if alternate:
                env['ALTERNATE_LOG'] = '1'
            if fail_ingest:
                env['FAIL_INGEST'] = '1'
            result = subprocess.run(['bash', str(test_script)], env=env,
                                    capture_output=True, text=True, timeout=30)
            posted = root / 'posted.json'
            return (result, state.read_text(), json.loads(posted.read_text()) if posted.exists() else None,
                    (root / 'stopped').exists(), (root / 'started').exists())

    def test_matching_state_still_reconciles_all_keys(self):
        result, state, posted, stopped, _ = self.run_recovery()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(posted, {'keys': ['test-key-1', 'test-key-2'],
                                  'base_url': 'https://old.trycloudflare.com/v1'})
        self.assertFalse(stopped)

    def test_existing_tunnel_uses_its_actual_log(self):
        result, state, posted, stopped, started = self.run_recovery(alternate=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(stopped)
        self.assertFalse(started)
        self.assertEqual(state, 'https://healthy.trycloudflare.com/v1\n')
        self.assertEqual(posted['base_url'], state.strip())

    def test_ingest_failure_keeps_state(self):
        result, state, _, _, _ = self.run_recovery(fail_ingest=True, dead=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(state, 'https://old.trycloudflare.com/v1\n')

    def test_rejects_edge_error_and_invalid_json(self):
        for mode in ('530', '401', 'invalid'):
            with self.subTest(mode=mode):
                result, state, posted, _, _ = self.run_recovery(mode=mode)
                self.assertNotEqual(result.returncode, 0)
                self.assertIsNone(posted)
                self.assertEqual(state, 'https://old.trycloudflare.com/v1\n')

    def test_restarts_owned_dead_tunnel_before_ingest(self):
        result, state, posted, stopped, started = self.run_recovery(dead=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(stopped)
        self.assertTrue(started)
        self.assertEqual(state, 'https://new.trycloudflare.com/v1\n')
        self.assertEqual(posted['base_url'], state.strip())


if __name__ == '__main__':
    unittest.main()

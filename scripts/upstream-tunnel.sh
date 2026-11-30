#!/usr/bin/env bash
# shortcut: quick tunnels can expire at any time; use a named tunnel for uptime.
# Re-run (or supervise) this script to recover and re-point existing pool keys.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOG=/tmp/cf.log
STATE=/tmp/upstream_base
PORT=20128
SITE=https://vxezrouter.vercel.app

# Serialize recovery, including state publication.
LOCK="$STATE.lock"
mkdir "$LOCK" 2>/dev/null || { echo "another recovery is running ($LOCK)" >&2; exit 1; }
umask 077
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"; rmdir "$LOCK"' EXIT

cd "$ROOT"
INGEST_SECRET=$(grep '^INGEST_SECRET=' .env.production.local | cut -d= -f2-)
[ -n "$INGEST_SECRET" ] || { echo "INGEST_SECRET missing from .env.production.local" >&2; exit 1; }
UPSTREAM_KEYS=$(grep '^UPSTREAM_API_KEYS=' .env.production.local | cut -d= -f2- || true)
[ -n "$UPSTREAM_KEYS" ] || { echo "UPSTREAM_API_KEYS missing from .env.production.local" >&2; exit 1; }

# Keep credentials out of process arguments, and reject header injection.
INGEST_SECRET="$INGEST_SECRET" UPSTREAM_KEYS="$UPSTREAM_KEYS" python3 - "$WORK" <<'PY'
import json, os, pathlib, sys
work = pathlib.Path(sys.argv[1])
def unquote(value):
    return value[1:-1] if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'" else value
secret = unquote(os.environ['INGEST_SECRET'])
keys = list(dict.fromkeys(k.strip() for k in unquote(os.environ['UPSTREAM_KEYS']).split(',') if k.strip()))
if not secret or not keys or any('\n' in s or '\r' in s for s in [secret, *keys]):
    raise SystemExit('invalid ingest secret or upstream keys')
(work / 'models.headers').write_text('Authorization: Bearer ' + keys[0] + '\n')
(work / 'ingest.headers').write_text('content-type: application/json\nx-ingest-secret: ' + secret + '\n')
(work / 'keys.json').write_text(json.dumps(keys))
PY
unset INGEST_SECRET UPSTREAM_KEYS

# Match only this user's exact tunnel invocation, not other cloudflared tunnels.
owned_pattern="(^|/)cloudflared tunnel --url http://127[.]0[.]0[.]1:$PORT --no-autoupdate --protocol http2$"
owned_pids() { pgrep -u "$(id -u)" -f "$owned_pattern" || true; }
stop_owned() {
  local pid command
  for pid in $(owned_pids); do
    command=$(ps -p "$pid" -o command= || true)
    [[ "$command" =~ $owned_pattern ]] || continue
    kill "$pid"
    for _ in $(seq 1 10); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 1
    done
    if kill -0 "$pid" 2>/dev/null; then
      echo "tunnel process $pid did not stop; refusing to start a duplicate" >&2
      return 1
    fi
  done
}
start_tunnel() {
  : >"$LOG"
  nohup cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate --protocol http2 >"$LOG" 2>&1 &
}
dead_tunnel() {
  grep -qiE 'Unauthorized: Tunnel not found' "$LOG" 2>/dev/null ||
    { [ "${code:-}" = 530 ] && grep -qiE '1033|tunnel not found' "$WORK/models.json"; }
}

# Some local resolvers drop trycloudflare names; pin a Cloudflare IPv4 edge.
edge=$(python3 -c 'import socket;print(next(a[4][0] for a in socket.getaddrinfo("www.cloudflare.com", 443, socket.AF_INET)))')
# An existing matching tunnel may have been recovered manually into another log.
# Read its stdout target instead of treating a stale default log as its health.
pids=$(owned_pids)
if [ -n "$pids" ]; then
  [ "$(printf '%s\n' "$pids" | wc -l | tr -d ' ')" = 1 ] || {
    echo "multiple matching tunnels; refusing ambiguous recovery" >&2; exit 1;
  }
  active_log=$(lsof -a -p "$pids" -d 1 -Fn 2>/dev/null | sed -n 's/^n//p' || true)
  [ -n "$active_log" ] && [ -f "$active_log" ] && [ -r "$active_log" ] || {
    echo "cannot identify the running tunnel's log; leaving it untouched" >&2; exit 1;
  }
  LOG=$active_log
fi
ready=0
for attempt in 1 2; do
  if dead_tunnel; then stop_owned; fi
  if [ -z "$(owned_pids)" ]; then start_tunnel; fi
  host=""
  for _ in $(seq 1 30); do
    host=$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$LOG" | tail -1 || true)
    [ -n "$host" ] && break
    sleep 1
  done
  [ -n "$host" ] || { echo "no tunnel hostname in $LOG" >&2; exit 1; }
  hostname=${host#https://}
  for _ in $(seq 1 15); do
    code=$(curl -s --connect-timeout 5 -m 8 --resolve "$hostname:443:$edge" \
      -H "@$WORK/models.headers" -o "$WORK/models.json" -w '%{http_code}' "$host/v1/models" || true)
    if [ "$code" = 200 ] && python3 - "$WORK/models.json" <<'PY'
import json, sys
try:
    body = json.load(open(sys.argv[1]))
    assert isinstance(body, dict) and isinstance(body.get('data'), list)
except (ValueError, OSError, AssertionError):
    sys.exit(1)
PY
    then
      ready=1
      break
    fi
    dead_tunnel && break
    sleep 2
  done
  [ "$ready" = 1 ] && break
  dead_tunnel || break
  # One restart only; never repoint the pool to a merely answering edge.
done
[ "$ready" = 1 ] || { echo "tunnel ${host:-unknown} not healthy (last=${code:-none})" >&2; exit 1; }

base="$host/v1"
python3 - "$WORK" "$base" <<'PY'
import json, pathlib, sys
work = pathlib.Path(sys.argv[1])
(work / 'payload.json').write_text(json.dumps({'keys': json.loads((work / 'keys.json').read_text()), 'base_url': sys.argv[2]}))
PY
# Always reconcile: a matching local state file does not prove DB persistence.
# Explicit base_url is stored by ingest; no Vercel env rm/add or deploy is needed.
curl -sf --connect-timeout 5 -m 30 -X POST "$SITE/api/ingest/upstreams" \
  -H "@$WORK/ingest.headers" --data-binary "@$WORK/payload.json" -o "$WORK/ingest.json"
python3 - "$WORK" <<'PY'
import json, pathlib, sys
work = pathlib.Path(sys.argv[1])
result = json.loads((work / 'ingest.json').read_text())
count = len(json.loads((work / 'keys.json').read_text()))
if result.get('ok') is not True or result.get('inserted', 0) + result.get('updated', 0) != count:
    raise SystemExit('ingest did not confirm every upstream key; state unchanged')
PY
# Publish only after ingest confirms all keys, with an atomic same-directory move.
printf '%s\n' "$base" >"$LOCK/base"
mv "$LOCK/base" "$STATE"
echo "pool re-pointed at $base"

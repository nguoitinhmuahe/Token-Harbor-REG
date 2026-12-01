#!/usr/bin/env bash
set -u

HERE="$(cd "$(dirname "$0")" && pwd -P)"
cd "$HERE"

if [ -n "${PYTHON:-}" ]; then
  PY="$PYTHON"
elif [ -x "$HERE/.venv/bin/python" ]; then
  PY="$HERE/.venv/bin/python"
elif command -v python3 >/dev/null 2>&1; then
  PY="$(command -v python3)"
else
  echo "[x] no Python found - run ./install.sh first, or set PYTHON" >&2
  exit 1
fi

export PYTHONIOENCODING=utf-8
: "${WEBUI_PORT:=8787}"
: "${GATE_PORT:=20130}"
: "${WEBUI_GATE:=1}"
: "${WEBUI_VPN:=0}"
: "${GATE_KEYPOOL:=1}"
: "${GATE_POOL_PREFIX:=a}"
: "${GATE_POOL_UP:=https://tokenharbor.ai}"
: "${GATE_POOL_V6:=0}"
: "${GATE_POOL_TRIES:=150}"
: "${VPN_REGIONS:=usa}"

if [ -f "$HERE/gate_boot.py" ]; then
  "$PY" -u "$HERE/gate_boot.py" &
fi

if [ -f "$HERE/guard.py" ]; then
  nohup "$PY" -u "$HERE/guard.py" >/dev/null 2>&1 &
fi

if [ "${WEBUI_OPEN:-1}" != "0" ]; then
  (
    sleep 3
    open -a Safari "http://127.0.0.1:$WEBUI_PORT" 2>/dev/null || open "http://127.0.0.1:$WEBUI_PORT" 2>/dev/null
  ) &
fi

echo "dashboard : http://127.0.0.1:$WEBUI_PORT"
echo "gateway   : http://127.0.0.1:$GATE_PORT/v1"

"$PY" -u "$HERE/webui.py"
rc=$?

if [ "$rc" -ne 0 ] && [ -t 1 ]; then
  printf '\n[!] panel exited unexpectedly. Press Enter to restart, Ctrl-C to quit.\n'
  read -r _
  exec "$0" "$@"
fi
exit "$rc"

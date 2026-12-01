#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd -P)"
cd "$HERE"

if ! command -v python3 >/dev/null 2>&1; then
  printf '[x] python3 not found - install Python 3.10+ first\n' >&2
  exit 1
fi

if ! python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 10) else 1)'; then
  printf '[x] Python 3.10+ required, found %s\n' "$(python3 -V 2>&1)" >&2
  exit 1
fi

PY="$HERE/.venv/bin/python"
if [ ! -x "$PY" ] || ! "$PY" -V >/dev/null 2>&1; then
  printf '[*] creating .venv\n'
  python3 -m venv --clear "$HERE/.venv"
fi

# shellcheck disable=SC1091
. "$HERE/.venv/bin/activate"

printf '[*] installing requirements\n'
"$PY" -m pip install -r "$HERE/requirements.txt"

printf '[*] fetching Camoufox\n'
"$PY" -m camoufox fetch

chmod +x "$HERE/start.sh"

printf '\n[done] start the panel with ./start.sh\n'

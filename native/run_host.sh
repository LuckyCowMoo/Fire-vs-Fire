#!/usr/bin/env bash
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
VENV_PY="$SCRIPT_DIR/../.venv/bin/python"

if [ ! -x "$VENV_PY" ]; then
  VENV_PY="$(command -v python3 || true)"
fi

exec "$VENV_PY" -u -B "$SCRIPT_DIR/echo_host_V2.py" "$@"

#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."

PORT="${1:-8000}"
HOST="${2:-127.0.0.1}"
export GUP_PORT="$PORT"
export GUP_HOST="$HOST"

if [ -x ".venv/Scripts/python.exe" ]; then
    VENV_PY=".venv/Scripts/python.exe"
elif [ -x ".venv/bin/python" ]; then
    VENV_PY=".venv/bin/python"
else
    echo "Dependencies missing. Run scripts/install-deps.sh first." >&2
    exit 1
fi

exec "$VENV_PY" -m uvicorn app.main:app --app-dir backend --host "$HOST" --port "$PORT" --no-access-log

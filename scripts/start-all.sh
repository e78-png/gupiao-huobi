#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."

PORT="${1:-8000}"
HOST="${2:-127.0.0.1}"

if [ ! -x ".venv/Scripts/python.exe" ] && [ ! -x ".venv/bin/python" ]; then
    echo "Dependencies missing. Run scripts/install-deps.sh first." >&2
    exit 1
fi

if [ ! -f "frontend/dist/index.html" ]; then
    if ! command -v npm >/dev/null 2>&1; then
        echo "[ERROR] Node.js/npm not found. Install Node.js 20.19+ or 22.12+, or run scripts/install-deps.sh first." >&2
        exit 1
    fi
    echo "Building frontend..."
    (cd frontend && npm run build)
    if [ ! -f "frontend/dist/index.html" ]; then
        echo "[ERROR] Frontend build finished without frontend/dist/index.html." >&2
        exit 1
    fi
fi

exec sh scripts/start-backend.sh "$PORT" "$HOST"

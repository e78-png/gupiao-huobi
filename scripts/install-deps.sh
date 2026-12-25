#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")/.."

PY=""
for candidate in python3 python; do
    if command -v "$candidate" >/dev/null 2>&1 && \
       "$candidate" -c "import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)" >/dev/null 2>&1; then
        PY="$candidate"
        break
    fi
done
if [ -z "$PY" ]; then
    echo "[ERROR] Python 3.11+ not found. Install Python 3.11 or newer and make sure it is on PATH." >&2
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "[ERROR] Node.js not found. Install Node.js 20.19+ or 22.12+ (npm is included)." >&2
    exit 1
fi
if ! node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)"; then
    echo "[ERROR] Node.js 20.19+ or 22.12+ is required. Current version: $(node --version)" >&2
    exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
    echo "[ERROR] npm not found. Reinstall Node.js with npm included." >&2
    exit 1
fi

if [ -x ".venv/Scripts/python.exe" ]; then
    VENV_PY=".venv/Scripts/python.exe"
elif [ -x ".venv/bin/python" ]; then
    VENV_PY=".venv/bin/python"
else
    echo "[1/4] create python venv .venv"
    "$PY" -m venv .venv
    if [ -x ".venv/Scripts/python.exe" ]; then
        VENV_PY=".venv/Scripts/python.exe"
    else
        VENV_PY=".venv/bin/python"
    fi
fi

echo "[2/4] install backend requirements"
"$VENV_PY" -m pip install --upgrade pip
"$VENV_PY" -m pip install -r backend/requirements.txt

echo "[3/4] install MCP server requirements"
"$VENV_PY" -m pip install -r backend/requirements-mcp.txt

echo "[4/4] install frontend packages"
(cd frontend && npm install --no-audit --no-fund)

echo
echo "DONE. Run scripts/start-all.sh to launch."

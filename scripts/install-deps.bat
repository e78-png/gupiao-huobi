@echo off
setlocal
cd /d "%~dp0.."

set "PYCMD="
python -c "import sys" >nul 2>nul && set "PYCMD=python"
if not defined PYCMD (
    py -3 -c "import sys" >nul 2>nul
    if not errorlevel 1 set "PYCMD=py -3"
)
if not defined PYCMD (
    echo [ERROR] Python 3.11+ not found. Install it from https://www.python.org/downloads/ and enable "Add python.exe to PATH".
    exit /b 1
)
%PYCMD% -c "import sys; sys.exit(0 if sys.version_info >= (3,11) else 1)"
if errorlevel 1 (
    echo [ERROR] Python 3.11 or newer is required. Current version:
    %PYCMD% --version
    exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js not found. Install Node.js 20.19+ or 22.12+ from https://nodejs.org/ ^(npm is included^).
    exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)"
if errorlevel 1 (
    echo [ERROR] Node.js 20.19+ or 22.12+ is required. Current version:
    node --version
    exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] npm not found. Reinstall Node.js with npm included.
    exit /b 1
)

echo [1/4] create python venv .venv
if not exist ".venv\Scripts\python.exe" (
    %PYCMD% -m venv .venv
    if errorlevel 1 (
        echo [ERROR] Failed to create .venv.
        exit /b 1
    )
)

echo [2/4] install backend requirements
".venv\Scripts\python.exe" -m pip install --upgrade pip
if errorlevel 1 exit /b 1
".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
if errorlevel 1 exit /b 1

echo [3/4] install MCP server requirements
".venv\Scripts\python.exe" -m pip install -r backend\requirements-mcp.txt
if errorlevel 1 exit /b 1

echo [4/4] install frontend packages
pushd frontend
call npm install --no-audit --no-fund
set "NPM_RC=%ERRORLEVEL%"
popd
if not "%NPM_RC%"=="0" exit /b %NPM_RC%

echo.
echo DONE. Run scripts\start-all.bat to launch.
endlocal

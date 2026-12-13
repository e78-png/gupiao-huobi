@echo off
setlocal
cd /d "%~dp0.."
echo [1/3] create python venv .venv
if not exist ".venv\Scripts\python.exe" python -m venv .venv
echo [2/4] install backend requirements
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r backend\requirements.txt
echo [3/4] install MCP server requirements
".venv\Scripts\python.exe" -m pip install -r backend\requirements-mcp.txt
echo [4/4] install frontend packages
pushd frontend
call npm install --no-audit --no-fund
popd
echo.
echo DONE. Run scripts\start-all.bat to launch.
endlocal

@echo off
setlocal
cd /d "%~dp0.."
set PORT=%~1
if "%PORT%"=="" set PORT=8000
if exist ".venv\Scripts\python.exe" (
    set PY=.venv\Scripts\python.exe
) else (
    set PY=python
)
echo Backend: http://127.0.0.1:%PORT%
%PY% -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port %PORT% --no-access-log
endlocal

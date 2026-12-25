@echo off
setlocal
cd /d "%~dp0.."
set PORT=%~1
if "%PORT%"=="" set PORT=8000
set HOST=%~2
if "%HOST%"=="" set HOST=127.0.0.1
set "GUP_PORT=%PORT%"
set "GUP_HOST=%HOST%"
if exist ".venv\Scripts\python.exe" (
    set PY=.venv\Scripts\python.exe
) else (
    set PY=python
)
echo Backend: http://127.0.0.1:%PORT%
if /i not "%HOST%"=="127.0.0.1" echo Listening on %HOST%:%PORT%
%PY% -m uvicorn app.main:app --app-dir backend --host %HOST% --port %PORT% --no-access-log
endlocal

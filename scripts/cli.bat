@echo off
setlocal
cd /d "%~dp0..\backend"
if exist "..\.venv\Scripts\python.exe" (
    set PY=..\.venv\Scripts\python.exe
) else (
    set PY=python
)
%PY% -m app.cli %*
rem keep app.cli exit code (failure = 1); endlocal must not reset it
set RC=%ERRORLEVEL%
endlocal & exit /b %RC%

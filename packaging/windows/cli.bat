@echo off
setlocal
for %%I in ("%~dp0..") do set "ROOT=%%~fI"
set "EXE=%ROOT%\server\gupiao.exe"
if not exist "%EXE%" (
    echo [ERROR] server\gupiao.exe not found. Please extract the release package completely and try again.
    exit /b 1
)
set "GUP_DATA_DIR=%ROOT%\data"
"%EXE%" cli %*
set RC=%ERRORLEVEL%
endlocal & exit /b %RC%

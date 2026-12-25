@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0.."

if not exist ".venv\Scripts\python.exe" (
    echo [x] .venv not found. Run scripts\install-deps.bat first.
    pause
    exit /b 1
)

if not exist "frontend\dist\index.html" (
    echo [*] Frontend build missing. Building...
    pushd frontend
    call npm run build
    if errorlevel 1 (
        popd
        echo [ERROR] Frontend build failed. Fix the error above and retry.
        pause
        exit /b 1
    )
    popd
)

if not exist "frontend\dist\index.html" (
    echo [ERROR] Frontend build finished without frontend\dist\index.html.
    pause
    exit /b 1
)

if "%GUP_PORT%"=="" set GUP_PORT=8000
set "GUP_HOST=0.0.0.0"

set "IPFILE=%TEMP%\gup-lan-ip.txt"
powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'Loopback|vEthernet|WSL|Tailscale|Radmin|VPN|Hyper-V|VMware|VirtualBox' -and ($_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' -or $_.IPAddress -match '^172\.(1[6-9]|2[0-9]|3[01])\.') } | Sort-Object InterfaceMetric | Select-Object -First 1).IPAddress" > "%IPFILE%"
set "LAN_IP="
for /f "usebackq tokens=*" %%a in ("%IPFILE%") do set "LAN_IP=%%a"
del "%IPFILE%" >nul 2>nul

echo.
echo ============================================================
echo   Gupiao Huobi - LAN mode
echo ============================================================
echo   Local URL   http://127.0.0.1:%GUP_PORT%
if defined LAN_IP (
    echo   LAN URL     http://%LAN_IP%:%GUP_PORT%   ^<-- open this on other devices
) else (
    echo   LAN URL     not detected ^(connect Wi-Fi or Ethernet and retry^)
)
echo   Bind        %GUP_HOST%:%GUP_PORT%
echo.
echo   Other devices must be on the same Wi-Fi/LAN.
echo   If the LAN URL is unreachable, allow the port in Windows Firewall:
echo     New-NetFirewallRule -DisplayName "Gupiao Huobi %GUP_PORT%" -Direction Inbound -Action Allow -Protocol TCP -LocalPort %GUP_PORT% -Profile Private
echo.
echo   Press Ctrl+C to stop the server.
echo ============================================================
echo.

set "PY=.venv\Scripts\python.exe"
%PY% -m uvicorn app.main:app --app-dir backend --host %GUP_HOST% --port %GUP_PORT% --no-access-log
set "RC=%ERRORLEVEL%"
endlocal & exit /b %RC%

@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0.."

rem ============================================================
rem  股鰾貨幣 · 區網啟動（手機同一個 Wi-Fi 直接連）
rem  綁定 0.0.0.0；連接埠 GUP_PORT（預設 8000）
rem ============================================================

if not exist ".venv\Scripts\python.exe" (
    echo [x] 找不到 .venv，請先執行 scripts\install-deps.bat
    pause
    exit /b 1
)

if not exist "frontend\dist\index.html" (
    echo [*] 沒有前端 build，正在建置...
    pushd frontend
    call npm run build
    popd
)

if "%GUP_PORT%"=="" set GUP_PORT=8000
set GUP_HOST=0.0.0.0

set "IPFILE=%TEMP%\gup-lan-ip.txt"
powershell -NoProfile -Command "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'Loopback|vEthernet|WSL|Tailscale|Radmin|VPN|Hyper-V|VMware|VirtualBox' -and ($_.IPAddress -like '192.168.*' -or $_.IPAddress -like '10.*' -or $_.IPAddress -match '^172\.(1[6-9]|2[0-9]|3[01])\.') } | Sort-Object InterfaceMetric | Select-Object -First 1).IPAddress" > "%IPFILE%"
set "LAN_IP="
for /f "usebackq tokens=*" %%a in ("%IPFILE%") do set "LAN_IP=%%a"

echo.
echo ============================================================
echo   股鰾貨幣 · 本機服務已啟動
echo ============================================================
echo   本機網址   http://127.0.0.1:%GUP_PORT%
if defined LAN_IP (
    echo   區網網址   http://%LAN_IP%:%GUP_PORT%   ^<-- 手機用這個
) else (
    echo   區網網址   尚未偵測到（請確認已連上 Wi-Fi 或有線網路）
)
echo   綁定位址   %GUP_HOST%:%GUP_PORT%
echo.
echo   手機請與這台電腦連同一個 Wi-Fi，然後開上面的「區網網址」。
echo   若手機打不開，需要放行 Windows 防火牆（管理員 PowerShell 執行）：
echo     New-NetFirewallRule -DisplayName "股鰾貨幣 %GUP_PORT%" -Direction Inbound -Action Allow -Protocol TCP -LocalPort %GUP_PORT% -Profile Private
echo.
echo   停止服務：關閉這個視窗或按 Ctrl+C
echo ============================================================
echo.

if exist ".venv\Scripts\python.exe" (
    set PY=.venv\Scripts\python.exe
) else (
    set PY=python
)
%PY% -m uvicorn app.main:app --app-dir backend --host %GUP_HOST% --port %GUP_PORT% --no-access-log
endlocal

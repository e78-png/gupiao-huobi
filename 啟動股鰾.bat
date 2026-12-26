@echo off
setlocal
set "LAUNCHER=%~dp0scripts\windows_launcher.ps1"
if not exist "%LAUNCHER%" (
    echo [ERROR] scripts\windows_launcher.ps1 not found.
    echo Please extract the release package completely and run this file again.
    pause
    exit /b 1
)
where powershell.exe >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Windows PowerShell was not found on this system.
    pause
    exit /b 1
)
start "" powershell.exe -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "%LAUNCHER%" %*
exit /b 0

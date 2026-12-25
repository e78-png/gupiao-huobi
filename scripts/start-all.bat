@echo off
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Dependencies missing. Run scripts\install-deps.bat first.
    pause
    exit /b 1
)
if exist "frontend\dist\index.html" goto run

where npm >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js/npm not found. Install Node.js 20.19+ or 22.12+, or run scripts\install-deps.bat first.
    pause
    exit /b 1
)
echo Building frontend...
pushd frontend
call npm run build
if errorlevel 1 (
    popd
    echo [ERROR] Frontend build failed. Fix the error above and retry.
    pause
    exit /b 1
)
popd
if not exist "frontend\dist\index.html" (
    echo [ERROR] Frontend build finished without frontend\dist\index.html.
    pause
    exit /b 1
)

:run
call scripts\start-backend.bat %*
endlocal

@echo off
setlocal
cd /d "%~dp0.."
if not exist ".venv\Scripts\python.exe" (
    echo Dependencies missing. Run scripts\install-deps.bat first.
    pause
    exit /b 1
)
if not exist "frontend\dist\index.html" (
    echo Building frontend...
    pushd frontend
    call npm run build
    popd
)
call scripts\start-backend.bat %*
endlocal

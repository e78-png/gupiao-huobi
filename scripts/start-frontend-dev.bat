@echo off
setlocal
cd /d "%~dp0..\frontend"
echo Frontend dev server: http://127.0.0.1:5173  (API proxy -> 127.0.0.1:8000)
call npm run dev
endlocal

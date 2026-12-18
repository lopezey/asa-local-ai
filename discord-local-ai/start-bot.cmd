@echo off
setlocal
cd /d "%~dp0"
if exist "..\Start Asa.cmd" (
  call "..\Start Asa.cmd"
  exit /b
)
if exist ".runtime\node\node.exe" set "PATH=%CD%\.runtime\node;%PATH%"
if not exist .env (echo Run setup-windows.cmd first and edit .env. & pause & exit /b 1)
call npm start
pause

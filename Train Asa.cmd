@echo off
setlocal
cd /d "%~dp0discord-local-ai" || exit /b 1
if exist ".runtime\node\node.exe" set "PATH=%CD%\.runtime\node;%PATH%"
if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
node --env-file=.env src/trainer.ts
if errorlevel 1 pause

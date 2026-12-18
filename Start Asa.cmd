@echo off
setlocal
cd /d "%~dp0discord-local-ai"
if exist ".runtime\node\node.exe" set "PATH=%CD%\.runtime\node;%PATH%"
if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
if not exist "node_modules\discord.js" (echo Install dependencies in discord-local-ai with npm ci. & pause & exit /b 1)
node --env-file=.env src/start.ts
if errorlevel 1 pause

@echo off
setlocal
cd /d "%~dp0"
if exist ".runtime\node\node.exe" set "PATH=%CD%\.runtime\node;%PATH%"
if exist "%LOCALAPPDATA%\Programs\Ollama\ollama.exe" set "PATH=%LOCALAPPDATA%\Programs\Ollama;%PATH%"
echo Installing free local Discord AI dependencies...
where node >nul 2>&1 || (echo Install Node.js 24 LTS first. & goto fail)
where py >nul 2>&1 || (echo Install Python 3.11 64-bit first. & goto fail)
where ollama >nul 2>&1 || (echo Install and open Ollama for Windows first. & goto fail)
call npm ci || goto fail
py -3.11 -m venv .venv || goto fail
".venv\Scripts\python.exe" -m pip install --upgrade pip || goto fail
".venv\Scripts\python.exe" -m pip install -r speech\requirements.txt || goto fail
ollama pull qwen3:4b-instruct || goto fail
if not exist .env copy .env.example .env >nul
echo Setup complete! Edit .env with Notepad, then open start-speech.cmd.
echo When speech server is ready, open start-bot.cmd.
pause
exit /b 0
:fail
echo Setup stopped. Read the error above and README.md.
pause
exit /b 1

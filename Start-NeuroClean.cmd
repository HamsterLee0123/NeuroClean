@echo off
cd /d "%~dp0"
where node >nul 2>&1 || (echo Please install Node.js 24 from https://nodejs.org/ & pause & exit /b 1)
echo Open http://127.0.0.1:8787/ in your browser. Keep this window open.
node --env-file-if-exists=.env tools/copilot-server.mjs
pause

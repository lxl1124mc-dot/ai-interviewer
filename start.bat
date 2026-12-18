@echo off
cd /d "%~dp0"
echo Starting AI Interviewer server...
start "agent-server" cmd /k node server.js
timeout /t 3 >nul
start "" http://localhost:8787/index-agent.html
exit

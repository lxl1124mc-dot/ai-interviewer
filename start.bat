@echo off
cd /d "%~dp0"
echo Starting AI Interviewer server...

rem 优先用 PATH 里的 node；没有则找 WorkBuddy 自带的 node（不写死版本号）
set "NODE_BIN="
where node >nul 2>&1 && set "NODE_BIN=node"
if not defined NODE_BIN (
  for /d %%D in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do (
    if exist "%%D\node.exe" set "NODE_BIN=%%D\node.exe"
  )
)
if not defined NODE_BIN (
  echo [ERROR] Node.js not found. Install Node.js 18+ or configure WorkBuddy's node.
  pause
  exit /b 1
)

start "agent-server" cmd /k %NODE_BIN% server.js
timeout /t 4 >nul
start "" http://localhost:8787/index-agent.html
exit

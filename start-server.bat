@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo 未检测到 Node.js，请先安装 Node.js
  pause
  exit /b 1
)
if not exist node_modules (
  echo 正在安装依赖，第一次需要稍等...
  call npm install
)
echo 正在启动 ClipBridge...
start "" http://127.0.0.1:8787
npm start
pause

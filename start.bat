@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在啟動 DaTaTools Web (http://127.0.0.1:3456)...
start "" "http://127.0.0.1:3456"
npm run start
pause

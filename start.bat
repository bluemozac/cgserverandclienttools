@echo off
chcp 65001 >nul
cd /d "%~dp0"

if not exist "node_modules\express" if not exist "server\node_modules\express" (
  echo [首次啟動] 偵測到尚未安裝相依套件，正在自動安裝...
  call npm install
  if errorlevel 1 (
    echo 安裝失敗，請檢查 Node.js 與網路狀態。
    pause
    exit /b 1
  )
)

if not exist "server\dist\index.js" (
  echo [首次啟動] 正在建置後端與前端...
  call npm run build
  if errorlevel 1 (
    echo 建置失敗，請查看上方錯誤訊息。
    pause
    exit /b 1
  )
)

if not exist "client\dist\index.html" (
  echo [首次啟動] 正在建置前端介面...
  call npm --prefix client run build
  if errorlevel 1 (
    echo 前端建置失敗，請查看上方錯誤訊息。
    pause
    exit /b 1
  )
)

echo 正在啟動 DaTaTools × CG Asset Studio (http://127.0.0.1:3456)...
start "" "http://127.0.0.1:3456"
call npm run start
pause

@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

title 初见 · 本地开源版（运行期间请保持窗口打开）

set "PORT=8766"
set "URL=http://127.0.0.1:%PORT%/"
set "NODE_BIN="

if exist "%~dp0runtime\node.exe" (
  set "NODE_BIN=%~dp0runtime\node.exe"
) else (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE_BIN=node"
)

if "%NODE_BIN%"=="" (
  echo ============================================================
  echo   未检测到 Node.js 运行环境
  echo ============================================================
  echo   1. 如果你下载的是便携版，请确认 runtime\node.exe 未被误删。
  echo   2. 如果你下载的是源码版，请先安装 Node.js 24+：
  echo      https://nodejs.org/
  echo ============================================================
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ok = $false; try { $c = New-Object System.Net.Sockets.TcpClient; $ar = $c.BeginConnect('127.0.0.1', 8766, $null, $null); if ($ar.AsyncWaitHandle.WaitOne(400, $false) -and $c.Connected) { $ok = $true }; $c.Close() } catch {}; if ($ok) { exit 0 } else { exit 1 }"

if not errorlevel 1 (
  echo [提示] 检测到初见本地版已在运行，正在为你打开浏览器...
  start "" "%URL%"
  timeout /t 2 /nobreak >nul
  exit /b 0
)

echo ============================================================
echo   正在启动「初见 · 本地开源免费版」...
echo   访问地址：%URL%
echo   数据目录：%~dp0data
echo.
echo   * 使用期间请保持此窗口打开，关闭窗口即停止服务。
echo   * 若尚未填写 API Key，可在网页右上角「设置 API Key」直接填写，
echo     或先双击「1_填写API密钥.bat」。
echo ============================================================
echo.

set "CHUJIAN_DATA_DIR=%~dp0data"

start "" /b powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Milliseconds 1500; Start-Process '%URL%'"

"%NODE_BIN%" "%~dp0server.mjs"
if errorlevel 1 (
  echo.
  echo [提示] 服务已停止或启动失败（请确认 Node.js 版本为 v24+）。
  pause
)

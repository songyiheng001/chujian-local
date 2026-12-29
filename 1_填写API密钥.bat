@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

title 初见本地开源版 - 填写 API 密钥

echo ============================================================
echo   初见 · 本地开源免费版 - API 密钥配置向导
echo ============================================================
echo.
echo 请选择要使用的生图平台（国内用户优先推荐 1 或 2）：
echo.
echo   [1] 阿里云百炼千问（推荐 · 国内直连，模型：qwen-image-2.1-pro）
echo   [2] 火山方舟 Seedream 5.5（国内直连，模型：doubao-seedream-5-5）
echo   [3] OpenAI 图片编辑（海外通道，模型：gpt-image-2.6-sunburst）
echo.

set "CHOICE="
set /p "CHOICE=请输入数字 1、2 或 3 后按回车 [默认 1]: "
if "%CHOICE%"=="" set "CHOICE=1"

if "%CHOICE%"=="1" (
  set "PROVIDER=dashscope"
  set "KEY_NAME=DASHSCOPE_API_KEY"
  set "PROVIDER_LABEL=阿里云百炼千问"
) else if "%CHOICE%"=="2" (
  set "PROVIDER=seedream"
  set "KEY_NAME=ARK_API_KEY"
  set "PROVIDER_LABEL=火山方舟 Seedream 5.5"
) else if "%CHOICE%"=="3" (
  set "PROVIDER=openai"
  set "KEY_NAME=OPENAI_API_KEY"
  set "PROVIDER_LABEL=OpenAI 图片编辑"
) else (
  echo.
  echo [提示] 输入无效，请重新运行并输入 1、2 或 3。
  pause
  exit /b 1
)

echo.
echo 已选择：%PROVIDER_LABEL%
echo 请右键粘贴你的 API Key，然后按回车：
set "API_KEY="
set /p "API_KEY=API Key: "

if "%API_KEY%"=="" (
  echo.
  echo [提示] 未输入 API Key，已取消写入。
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$envPath = Join-Path (Get-Location) '.env';" ^
  "$lines = if (Test-Path -LiteralPath $envPath) { Get-Content -LiteralPath $envPath -Encoding UTF8 } else { @() };" ^
  "$updates = [ordered]@{ 'CHUJIAN_ENABLE_LIVE'='true'; 'CHUJIAN_IMAGE_PROVIDER'=$env:PROVIDER; $env:KEY_NAME=$env:API_KEY.Trim() };" ^
  "$seen = @{};" ^
  "$out = New-Object System.Collections.Generic.List[string];" ^
  "foreach ($line in $lines) {" ^
  "  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=') {" ^
  "    $k = $Matches[1];" ^
  "    if ($updates.Contains($k)) { $out.Add($k + '=' + $updates[$k]); $seen[$k] = $true; continue }" ^
  "  }" ^
  "  $out.Add($line)" ^
  "}" ^
  "foreach ($k in $updates.Keys) { if (-not $seen.ContainsKey($k)) { $out.Add($k + '=' + $updates[$k]) } }" ^
  "$utf8NoBom = New-Object System.Text.UTF8Encoding($false);" ^
  "[System.IO.File]::WriteAllLines($envPath, $out, $utf8NoBom)"

if errorlevel 1 (
  echo.
  echo [错误] 写入 .env 失败，请检查文件夹写入权限。
  pause
  exit /b 1
)

echo.
echo ============================================================
echo   配置完成！已保存到本目录 .env 文件。
echo   当前引擎：%PROVIDER_LABEL%
echo.
echo   下一步：请双击「2_双击启动初见本地版.bat」开始使用！
echo ============================================================
echo.
pause

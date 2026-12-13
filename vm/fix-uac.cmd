@echo off
setlocal
chcp 65001 >nul
set "HERE=%~dp0"
if "%HERE:~0,2%"=="\\" (
  set "DEST=%TEMP%\LushiSetup"
  if not exist "%DEST%" mkdir "%DEST%" >nul 2>&1
  copy /y "%~f0" "%DEST%\" >nul
  copy /y "%HERE%fix-uac.ps1" "%DEST%\" >nul
  set "LUSHI_SETUP_EXCHANGE=%HERE%"
  start "" "%DEST%\fix-uac.cmd" %*
  exit /b
)
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
if not defined LUSHI_SETUP_EXCHANGE set "LUSHI_SETUP_EXCHANGE=\\vmware-host\Shared Folders\LushiExchange"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0fix-uac.ps1" %*
echo.
pause

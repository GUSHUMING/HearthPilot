@echo off
setlocal
cd /d "%SystemRoot%"
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0vm\restore-guest.ps1"
if errorlevel 1 pause

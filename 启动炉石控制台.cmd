@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\build-launcher.ps1" -Launch
if errorlevel 1 pause

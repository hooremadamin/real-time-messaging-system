@echo off
rem Double-click to set up and start Pulse. See scripts\start-pulse.ps1 for the steps.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-pulse.ps1" %*
echo.
pause

@echo off
rem Cài đặt TaskLedger trên Windows: bấm đúp file này, hoặc chạy "setup.cmd -NoDocker" nếu tự cài MySQL.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup.ps1" %*
set "CODE=%ERRORLEVEL%"
echo.
pause
exit /b %CODE%

@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\tunnel-menu.ps1"
exit /b %ERRORLEVEL%

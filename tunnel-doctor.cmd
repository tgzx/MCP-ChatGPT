@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\tunnel.ps1" doctor %*
exit /b %ERRORLEVEL%

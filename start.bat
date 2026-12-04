@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PATH=%LOCALAPPDATA%\Programs\nodejs;%LOCALAPPDATA%\Microsoft\WinGet\Links;%PATH%"
echo Starting SoraSound Music Player & YouTube to MP3...
node server/index.js
pause

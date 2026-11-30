@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 在桌面和开始菜单建「ArtLoom」快捷方式（见 tools\shortcut.ps1）
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\shortcut.ps1"
timeout /t 3 >nul

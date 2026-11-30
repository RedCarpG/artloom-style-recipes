@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 重启 ArtLoom（改了代码要重启才生效）：先关后台再开，再开一个窗口；正在出图会先弹窗问。细节见 tools\start.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\start.ps1" -Restart

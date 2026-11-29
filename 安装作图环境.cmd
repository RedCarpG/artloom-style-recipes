@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 在新电脑或新的工作区里装好即梦 CLI、检测模型，检查 Python、ComfyUI、Claude Code。说明见 tools\setup.ps1 开头
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\setup.ps1" %*
pause

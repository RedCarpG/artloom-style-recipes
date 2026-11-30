@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 打开 ArtLoom：后台已经开着就只开一个窗口，不重启；没开就在后台开（不留黑色窗口）再开窗口；没起来就弹窗说原因。
rem 要重启（改了代码）用 重启 ArtLoom.cmd。细节见 tools\start.ps1。下面的命令行只能写英文，写中文 cmd 会读错
powershell -NoProfile -ExecutionPolicy Bypass -File "tools\start.ps1"

@echo off
chcp 65001 >nul
rem 关掉在后台开着的 ArtLoom
set found=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:"127.0.0.1:17567 .*LISTENING"') do (taskkill /pid %%p /f >nul 2>&1 & set found=1)
if defined found (echo ArtLoom 已关闭。) else (echo ArtLoom 没有开着。)
timeout /t 2 >nul

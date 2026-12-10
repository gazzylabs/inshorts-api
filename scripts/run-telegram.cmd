@echo off
rem Posts new Inshorts stories to Telegram. Run by Windows Task Scheduler every 15 min.
cd /d "%~dp0.."
echo ===== %date% %time% >> logs\telegram.log
"C:\Program Files\nodejs\node.exe" --env-file-if-exists=.env --import tsx scripts\telegram.ts >> logs\telegram.log 2>&1

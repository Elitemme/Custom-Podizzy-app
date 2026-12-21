@echo off
cd /d "%~dp0"
node scripts/prepare-for-editing.mjs %*
pause

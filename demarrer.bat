@echo off
rem Windows : double-cliquer pour lancer le relais Talkback
cd /d "%~dp0"
if not exist node_modules call npm install
npm start
pause

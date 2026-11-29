@echo off
rem Windows: double-click to start the Talkback relay
cd /d "%~dp0"
if not exist node_modules call npm install
npm start
pause

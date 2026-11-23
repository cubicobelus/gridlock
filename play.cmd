@echo off
rem Double-click to play: starts the local server and opens the game in your browser.
rem Keep this window open while playing; close it to stop.
cd /d "%~dp0"
node tools\serve.mjs 8123 --open
if errorlevel 1 pause

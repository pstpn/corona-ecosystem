@echo off
cd /d "%~dp0"
corona.exe -open %*
if errorlevel 1 pause

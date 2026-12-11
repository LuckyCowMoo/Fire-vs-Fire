@echo off
title Fire vs Fire - Native Host Installer
echo Starting Fire vs Fire Setup...
start "" /b powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0native\install-gui.ps1" -ExtensionId "firevsfire@luckycowmoo.github.io"
exit /b 0

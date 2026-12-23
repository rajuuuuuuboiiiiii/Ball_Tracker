@echo off
title Throw Tracker
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server\server.ps1" %*
pause

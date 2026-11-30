@echo off
cd /d "%~dp0"
if not exist .env (
  echo Create .env from .env.example first. See README.md section 3.
  pause
  exit /b 1
)
call npm.cmd start
if errorlevel 1 pause

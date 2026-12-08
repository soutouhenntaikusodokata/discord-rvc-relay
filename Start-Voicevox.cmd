@echo off
setlocal
set "VOICEVOX_ENGINE=%LOCALAPPDATA%\Programs\VOICEVOX\vv-engine\run.exe"
if not exist "%VOICEVOX_ENGINE%" (
  echo VOICEVOX Engine not found. Start the VOICEVOX app instead.
  pause
  exit /b 1
)
"%VOICEVOX_ENGINE%" --host 127.0.0.1 --port 50021 --cpu_num_threads 2
if errorlevel 1 pause

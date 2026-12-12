@echo off
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 20 or newer.
  pause
  exit /b 1
)
powershell.exe -NoProfile -Command "Start-Process -FilePath 'node.exe' -ArgumentList 'pc/gui.mjs' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"

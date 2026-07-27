@echo off
cd /d "%~dp0"

if not exist "node_modules\electron\dist\electron.exe" (
  echo Reality Lens runtime is not installed.
  echo Run: npm.cmd install
  echo Then run: npm.cmd exec install-electron
  pause
  exit /b 1
)

call npm.cmd start

if errorlevel 1 (
  echo.
  echo Reality Lens stopped with an error.
  pause
)

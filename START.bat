@echo off
title Fest Portal Launcher
echo ========================================================
echo [1/3] Ensuring clean ports 5000 and 8000...
echo ========================================================
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p=(Get-NetTCPConnection -LocalPort 5000, 8000 -ErrorAction SilentlyContinue).OwningProcess | Select-Object -Unique; foreach($id in $p){ if($id -gt 0){ Stop-Process -Id $id -Force -ErrorAction SilentlyContinue } }"

timeout /t 1 /nobreak >nul

if not exist "%~dp0backend\.env" (
  echo.
  echo  !! backend\.env is missing.
  echo     Copy backend\.env.example to backend\.env and put your
  echo     MongoDB Atlas connection string in it, then run this again.
  echo.
  pause
  exit /b 1
)

if not exist "%~dp0backend\node_modules" (
  echo Installing backend dependencies, one moment...
  pushd "%~dp0backend" && call npm install && popd
)

echo ========================================================
echo [2/3] Starting Fest Backend Server (Port 5000)...
echo ========================================================
start "Fest Backend (Port 5000)" cmd /k "cd /d "%~dp0backend" && node server.js"

timeout /t 2 /nobreak >nul

echo ========================================================
echo [3/3] Starting Fest Frontend Website (Port 8000)...
echo ========================================================
start "Fest Frontend (Port 8000)" cmd /k "cd /d "%~dp0frontend" && node serve.js"

timeout /t 2 /nobreak >nul

echo Opening Public Site and Admin Console in Browser...
start http://localhost:8000/
start http://localhost:8000/admin
echo ========================================================
echo Everything is running!
echo Public Website:       http://localhost:8000/
echo Admin Command Center: http://localhost:8000/admin
echo Default Admin:        admin / admin123  (change it in Fest Settings)
echo Registration page:    http://localhost:8000/register.html
echo.
echo Set the UPI ID and QR image in Fest Settings before students register.
echo ========================================================

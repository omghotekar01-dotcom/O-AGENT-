@echo off
setlocal EnableExtensions
title O-AGENT - One Click Mission Control
cd /d "%~dp0"
echo.
echo ================================================
echo   O-AGENT - ONE CLICK PRIVATE MISSION CONTROL
echo ================================================
echo.
where node >nul 2>nul
if errorlevel 1 (
  echo [FIX] Install Node.js 22.12 or newer, then double-click this same file again.
  goto :end
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
  echo [FIX] Update Node.js to version 22.12 or newer.
  goto :end
)
if not exist "scripts\one-click-pilot.mjs" (
  echo [FIX] Complete project files are missing. Pull the full O-AGENT development branch.
  goto :end
)
if /i "%~1"=="--providers" (
  echo Select approved-turn providers for this launch only.
  echo Provider accounts and billing limits apply. No automatic sign-in.
  set "OAGENT_ENABLE_CLAUDE_AGENT_SDK=0"
  set "OAGENT_ENABLE_COPILOT_SDK=0"
  set "OAGENT_ENABLE_SDK_DISCOVERY=0"
  set "OAGENT_SYNC_SDK_TEXT=0"
  choice /C NY /M "Enable Claude Agent SDK for approved work"
  if errorlevel 3 goto :end
  if errorlevel 2 set "OAGENT_ENABLE_CLAUDE_AGENT_SDK=1"
  choice /C NY /M "Enable GitHub Copilot SDK for approved work"
  if errorlevel 3 goto :end
  if errorlevel 2 set "OAGENT_ENABLE_COPILOT_SDK=1"
  choice /C NY /M "Sync saved session metadata for enabled SDKs inside the trusted project"
  if errorlevel 3 goto :end
  if errorlevel 2 (
    set "OAGENT_ENABLE_SDK_DISCOVERY=1"
    echo Chat text may contain private information. Only enable for your own private server.
    choice /C NY /M "Sync recent Claude Code and Copilot user and assistant text from this project"
    if errorlevel 3 goto :end
    if errorlevel 2 set "OAGENT_SYNC_SDK_TEXT=1"
  )
)
node "scripts\one-click-pilot.mjs"
if errorlevel 1 (
  echo.
  echo [NOT READY] Follow the [FIX] message above.
  echo Do not delete your Docker data or private .env.local settings.
) else (
  echo.
  echo [INFO] You may run this same file again when your worker is stopped.
)
:end
echo.
pause
endlocal

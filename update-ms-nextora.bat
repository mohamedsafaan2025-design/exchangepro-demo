@echo off
chcp 65001 >nul
title MS Nextora - update
REM Put this file inside your project folder (or an empty folder) and double-click it.
REM It brings the folder up to date with the latest MS Nextora version on GitHub.
REM It never deletes your own changes: if git can't merge them, it stops and tells you.

set REPO=https://github.com/mohamedsafaan2025-design/exchangepro-demo.git
set BRANCH=claude/ms-nextora-system-0jbywv
cd /d "%~dp0"

where git >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Git is not installed on this computer.
  echo  Install it from https://git-scm.com/download/win then run this file again.
  echo  Or unzip ms-nextora-all.zip over this folder instead.
  echo.
  pause
  exit /b 1
)

if exist ".git" (
  echo Updating this folder...
  git fetch origin %BRANCH% || goto fail
  git checkout %BRANCH% 2>nul || git checkout -b %BRANCH% origin/%BRANCH% || goto fail
  git pull --no-edit origin %BRANCH% || goto fail
) else (
  if exist "exchangepro-demo\.git" (
    cd exchangepro-demo
    echo Updating exchangepro-demo...
    git fetch origin %BRANCH% || goto fail
    git checkout %BRANCH% 2>nul || git checkout -b %BRANCH% origin/%BRANCH% || goto fail
    git pull --no-edit origin %BRANCH% || goto fail
  ) else (
    echo Downloading MS Nextora into exchangepro-demo...
    git clone -b %BRANCH% %REPO% exchangepro-demo || goto fail
    cd exchangepro-demo
  )
)

where npm >nul 2>nul
if not errorlevel 1 (
  echo Installing packages...
  call npm install --no-audit --no-fund
)

echo.
echo  Done. Latest version:
git log --oneline -1
echo  Folder: %CD%
echo.
pause
exit /b 0

:fail
echo.
echo  Something stopped the update (see the message above).
echo  Your files were not deleted. Send a photo of this window to Claude.
echo.
pause
exit /b 1

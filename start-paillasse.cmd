@echo off
rem Start Paillasse (standalone mockup). Double-click, or run from a console.
set HERE=%~dp0
if exist "%HERE%python\python.exe" (
  "%HERE%python\python.exe" "%HERE%start-paillasse.py" %*
) else if exist "%HERE%.venv\Scripts\python.exe" (
  "%HERE%.venv\Scripts\python.exe" "%HERE%start-paillasse.py" %*
) else (
  echo Paillasse is not installed: run "py -3.13 scripts\setup_dev.py" first, or use the offline bundle.
  pause
)

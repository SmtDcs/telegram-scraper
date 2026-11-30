@echo off
cd /d "%~dp0"

where uv >nul 2>&1
if errorlevel 1 (
  echo uv not found. Please install uv from https://docs.astral.sh/uv/ and re-run.
  pause
  exit /b 1
)

if not exist ".env" if exist ".env.example" copy ".env.example" ".env" >nul
if not exist ".venv" uv sync --python 3.12 --extra local

echo Starting TeleHarvest at http://127.0.0.1:8765 ...
uv run tgscrape start %*

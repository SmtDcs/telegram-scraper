#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv bulunamadi — otomatik kuruluyor (installing uv)..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
  export PATH="$HOME/.local/bin:$PATH"
fi

if [ ! -f ".env" ] && [ -f ".env.example" ]; then
  cp .env.example .env
fi

if [ ! -d ".venv" ]; then
  echo "Ilk kurulum yapiliyor (installing dependencies)..."
  uv sync --python 3.12
fi

echo "TeleHarvest baslatiliyor -> http://127.0.0.1:8765"
exec uv run tgscrape start "$@"

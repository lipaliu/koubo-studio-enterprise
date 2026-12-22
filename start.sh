#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

# Python 选择顺序：环境变量 PYTHON > 项目内 .venv > 本机 koubo-studio 的 .venv312（带 mlx-whisper）> 系统 python3
if [ -n "${PYTHON:-}" ]; then
  PY_BIN="$PYTHON"
elif [ -x "$DIR/.venv/bin/python" ]; then
  PY_BIN="$DIR/.venv/bin/python"
elif [ -x "$HOME/.gemini/antigravity/scratch/koubo-studio/.venv312/bin/python" ]; then
  PY_BIN="$HOME/.gemini/antigravity/scratch/koubo-studio/.venv312/bin/python"
else
  PY_BIN="$(command -v python3)"
fi

PY_DIR="$(dirname "$PY_BIN")"
export PATH="$PY_DIR:/opt/homebrew/bin:/usr/local/bin:$PATH"

PORT="${PORT:-18790}"
HOST="${HOST:-0.0.0.0}"

exec "$PY_BIN" "$DIR/server/app.py" --host "$HOST" --port "$PORT"

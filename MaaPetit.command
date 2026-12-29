#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export PORT=18856
unset MAAPETIT_BUILD_DIR
url="http://127.0.0.1:$PORT"
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null; then
  echo "端口 $PORT 已被占用，请先检查原服务。"
  exit 1
fi
exec node port/serve-browser.mjs

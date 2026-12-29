#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
TSC=${TSC:-../../client/node_modules/.bin/tsc}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
"$TSC" --strict --target ES2022 --module commonjs --moduleResolution node --lib ES2022,DOM --outDir "$TMP" index.ts
IO_BUILD="$TMP" node --test tests/remote-io.test.cjs

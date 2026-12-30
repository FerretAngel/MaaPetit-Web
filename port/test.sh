#!/bin/bash
# Run the offline adapters against project assets without connecting a device.
set -euo pipefail
cd "$(dirname "$0")/.."
node --test port/browser-assets.test.mjs port/qq.test.mjs web-adapters/remote-io/vendor/crossdesk/tests/*.js
bash web-adapters/remote-io/tests/run.sh
node port/audio/tests/original-monitor.cjs
node port/engine/tests/worker-lifetime.cjs
node port/engine/tests/model-smoke.mjs
mkdir -p port/engine/build
node port/engine/tests/ocr-original-smoke.mjs > port/engine/build/ocr-original.log
python3 port/engine/tests/compare-native-ocr.py
node port/engine/tests/python-visual-smoke.mjs
for script in port/runtime/smoke-* port/runtime/tests/{capture-recovery,geometry-native,repeated-native}.mjs; do
  node "$script"
done

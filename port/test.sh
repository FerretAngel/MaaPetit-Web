#!/bin/bash
# Run the offline adapters against project assets without connecting a device.
set -euo pipefail
cd "$(dirname "$0")/.."

# Report elapsed seconds on stderr so OCR comparison reads the original output.
# Arguments: executable and arguments. Returns the command's exit code.
timed_test() {
  local start=$SECONDS status=0
  printf 'START %s\n' "$*" >&2
  "$@" || status=$?
  printf 'END   %s (%ds, status %d)\n' "$*" "$((SECONDS-start))" "$status" >&2
  return "$status"
}

# Run adapter and model checks. Only this group writes the native OCR log.
test_adapters_and_engine() {
  timed_test node --test port/browser-assets.test.mjs port/qq.test.mjs web-adapters/remote-io/vendor/crossdesk/tests/*.js
  timed_test bash web-adapters/remote-io/tests/run.sh
  timed_test node port/audio/tests/original-monitor.cjs
  timed_test node port/engine/tests/worker-lifetime.cjs
  timed_test node port/engine/tests/model-smoke.mjs
  mkdir -p port/engine/build
  timed_test node port/engine/tests/ocr-original-smoke.mjs > port/engine/build/ocr-original.log
  timed_test python3 port/engine/tests/compare-native-ocr.py
  timed_test node port/engine/tests/python-visual-smoke.mjs
  timed_test node port/runtime/smoke-model-worker.mjs
}

# Each runtime fixture starts its own engine or Python worker; keep them sequential.
test_runtime() {
  local script
  for script in port/runtime/smoke-* port/runtime/tests/{capture-recovery,geometry-native,repeated-native}.mjs; do
    # Balance the two groups by running the model worker with the other model checks.
    if [[ "$script" == port/runtime/smoke-model-worker.mjs ]]; then continue; fi
    timed_test node "$script"
  done
}

# Limit simultaneous memory-heavy suites. Local runs stay serial by default.
jobs=1
if [[ "${CI:-}" == true && "$(uname -s)" == Linux && "$(nproc)" -gt 1 ]]; then
  jobs=2
fi
case "${MAAPETIT_TEST_JOBS:-$jobs}" in
  1)
    test_adapters_and_engine
    test_runtime
    ;;
  2)
    test_adapters_and_engine &
    adapters_pid=$!
    test_runtime &
    runtime_pid=$!
    # A bare wait hides failures. Reap both groups and propagate either exit code.
    status=0
    wait "$adapters_pid" || status=$?
    wait "$runtime_pid" || status=$?
    exit "$status"
    ;;
  *)
    echo "MAAPETIT_TEST_JOBS must be 1 or 2" >&2
    exit 2
    ;;
esac

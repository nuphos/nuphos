#!/bin/bash
set -euo pipefail

# Run after building/installing the Debug app. This fixture never contacts
# the backend or modifies the signed-in user's conversations.
device=${1:-booted}
launch=$(xcrun simctl launch --terminate-running-process "$device" ai.nuphos.ios -scroll-regression)
pid=${launch##*: }
for attempt in {1..180}; do
  logs=$(xcrun simctl spawn "$device" log show --last 10m --style compact \
    --predicate "processID == $pid AND eventMessage CONTAINS \"scroll_regression\"" 2>/dev/null)
  if [[ "$logs" == *"name=suite_complete"* ]]; then
    printf '%s\n' "$logs"
    if printf '%s\n' "$logs" | grep 'passed=false' | sed 's/^/FAIL: /' >&2; then exit 1; fi
    exit 0
  fi
  sleep 1
done
echo "Timed out waiting for scroll regression results (PID $pid)" >&2
exit 1

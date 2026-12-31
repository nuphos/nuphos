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
    # The fixture counts its cases, so a result missing from the log fails too.
    cases=$(printf '%s\n' "$logs" | sed -n 's/.*name=suite_complete .*cases=\([0-9][0-9]*\).*/\1/p')
    passed=$(printf '%s\n' "$logs" | grep -v name=suite_complete | grep -c ' passed=true' || true)
    if [ "${cases:-0}" -gt 0 ] && [ "$passed" = "$cases" ]; then exit 0; fi
    printf '%s\n' "$logs" | sed -n 's/.* passed=false/FAIL: &/p' >&2
    echo "FAIL: $passed of ${cases:-an unknown number of} cases passed" >&2
    exit 1
  fi
  sleep 1
done
echo "Timed out waiting for scroll regression results (PID $pid)" >&2
exit 1

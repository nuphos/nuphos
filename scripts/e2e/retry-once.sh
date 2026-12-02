#!/bin/bash
# Runs one suite of scenarios: `bash scripts/e2e/retry-once.sh <command...>`. With E2E_RETRY=true
# (the merge queue, where e2e is required) a failed run goes once more, so one flaky scenario
# does not eject the group; the retry is flagged, and the first attempt's artifacts are kept
# beside the second's as <E2E_ARTIFACTS>-first-attempt.
set -uo pipefail
"$@" && exit 0
status=$?
[ "${E2E_RETRY:-}" = true ] || exit "$status"
echo "::warning title=e2e retried::$* failed with exit code $status; running it once more"
if [ -n "${E2E_ARTIFACTS:-}" ] && [ -d "$E2E_ARTIFACTS" ]; then
  # Never uploaded: the database and the app's sign-in files.
  rm -rf "$E2E_ARTIFACTS/mongo" "$E2E_ARTIFACTS/sign-in" "$E2E_ARTIFACTS-first-attempt"
  mv "$E2E_ARTIFACTS" "$E2E_ARTIFACTS-first-attempt"
  mkdir -p "$E2E_ARTIFACTS"
fi
"$@"

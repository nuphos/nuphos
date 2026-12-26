#!/usr/bin/env bash
# Runs a command with its output in a file, printed once the command has ended.
# The backend unit tests write their log lines while they run: when the runner reads
# the step's pipe slowly, a test blocks on that write and fails its time limit (#8185).
log=$(mktemp)
status=0
"$@" >"$log" 2>&1 || status=$?
cat "$log"
rm -f "$log"
exit "$status"

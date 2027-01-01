#!/usr/bin/env bash
# Prints true when all that changed from <base> to <head> is versions: `version` fields, the App
# Store notes and the runtime's SDK pins, as in a release pull request. ci.yml says what that skips.
# A failed diff or jq fails the script or prints false, never true.
set -euo pipefail
base=$1 head=$2
files=$(git diff --no-renames --name-only "$base" "$head")
only=true
while read -r f; do
  case "$f" in
    apps/cli/* | apps/ios/whats-new.txt) ;;
    # The runtime's SDK pins; its own code under apps/runtime is not a bump (#4481).
    apps/runtime/README.md | apps/runtime/image/Dockerfile | apps/runtime/image/*-acp/package*.json) ;;
    apps/*/package.json)
      old=$(git show "$base:$f" | jq -S 'del(.version)') &&
        new=$(git show "$head:$f" | jq -S 'del(.version)') &&
        [ "$old" = "$new" ] || only=false ;;
    *) only=false ;;
  esac
done <<< "$files"
echo "$only"

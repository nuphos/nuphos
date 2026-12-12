#!/bin/bash
# Builds jq as an ios_system command framework with the recipe that ships in ios_system's own
# source tree (build-jq.sh: checksum-pinned jq tarball and its streams patch), from the ios_system
# checkout build-dash.sh unpacks. Output: $JQ_OUT/jq.xcframework.
set -euo pipefail
source "$(dirname "$0")/common.sh"
S=$DASH_SRC/.build/dash-xcframeworks/source/ios_system
[ -f "$S/build-jq.sh" ] || bash "$(dirname "$0")/build-dash.sh"
log "building jq"
bash "$S/build-jq.sh" > "$WORK/deps/jq-build.log" 2>&1 || { tail -30 "$WORK/deps/jq-build.log"; die "jq build failed"; }
rm -rf "$JQ_OUT"; mkdir -p "$JQ_OUT"
cp -R "$S/.build/jq/output/jq.xcframework" "$JQ_OUT/"
log "done: $JQ_OUT/jq.xcframework"

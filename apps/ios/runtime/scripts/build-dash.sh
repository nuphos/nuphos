#!/bin/bash
# Builds dash_iOS (a POSIX sh on top of ios_system) for device and simulator, including the
# arm64 simulator slice the upstream release lacks. build_dash.sh also builds ios_system from
# source at the commit it pins; the app embeds that ios_system, not the release one, and the
# release command frameworks (fetch-ios-system.sh) load it by the same install name.
# Needs ncurses host tools (brew install ncurses), jq and Xcode. Output: $DASH_OUT.
set -euo pipefail
source "$(dirname "$0")/common.sh"

NC=$(brew --prefix ncurses 2>/dev/null)/bin
[ -x "$NC/tic" ] || die "ncurses host tools missing: brew install ncurses"
command -v jq >/dev/null || die "jq missing"

[ -d "$DASH_SRC/.git" ] || git clone -q "$DASH_REPO" "$DASH_SRC"
git -C "$DASH_SRC" cat-file -e "$DASH_REV^{commit}" 2>/dev/null || git -C "$DASH_SRC" fetch -q origin "$DASH_REV"
git -C "$DASH_SRC" checkout -q --force "$DASH_REV"
git -C "$DASH_SRC" apply "$PATCHES/dash_iOS/dash_iOS.diff"
# The patched build_dash.sh applies this to the ios_system source it unpacks.
cp "$PATCHES/ios_system/ios_system.diff" "$DASH_SRC/.ios_system-local.patch"

log "building dash_iOS $(echo "$DASH_REV" | cut -c1-10) (logs: $DASH_SRC/.build/dash-xcframeworks)"
PATH="$NC:$PATH" bash "$DASH_SRC/build_dash.sh"

B=$DASH_SRC/.build/dash-xcframeworks
rm -rf "$DASH_OUT"; mkdir -p "$DASH_OUT"
cp -R "$B/dist/"*.xcframework "$DASH_OUT/"
for s in iphoneos-arm64 iphonesimulator-arm64; do
  cp -R "$B/slices/$s/core/ios_system.framework" "$DASH_OUT/ios_system-$s.framework"
done
cp "$B/source/ios_system/Resources/commandDictionary.plist" "$DASH_OUT/"
log "done: $(ls "$DASH_OUT" | tr '\n' ' ')"

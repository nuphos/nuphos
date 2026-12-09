#!/bin/bash
# Builds the Nuphos iOS app with the runtime linked in, so This iPhone is available, from what
# package.sh left under $OUT. The app's own project is unchanged: the runtime comes in through
# nuphos-runtime.xcconfig, then the shell's frameworks and command table are copied into the
# app bundle and the bundle is signed again (frameworks first, then the app with the
# entitlements Xcode gave it).
#   build-app.sh [simulator|device] [xcodebuild settings...]
# Extra arguments go to xcodebuild, e.g. DEVELOPMENT_TEAM=<team> for a device build. The app is
# left in $WORK/app/Build/Products/Debug-<sdk>/nuphos-ios.app.
set -euo pipefail
# shellcheck source=common.sh
source "$(dirname "$0")/common.sh"

case ${1:-simulator} in
  simulator) sdk=iphonesimulator destination='generic/platform=iOS Simulator' ;;
  device) sdk=iphoneos destination='generic/platform=iOS' ;;
  *) die "usage: build-app.sh [simulator|device] [xcodebuild settings...]" ;;
esac
shift $(($# > 0 ? 1 : 0))

xcconfig=$OUT/nuphos-runtime.xcconfig
bundle=$OUT/bundle-$sdk
[ -f "$xcconfig" ] && [ -d "$bundle/Frameworks" ] || die "run package.sh first"

derived=$WORK/app
log "building the app for $sdk"
xcodebuild -project "$RT/../nuphos-ios.xcodeproj" -scheme nuphos-ios -configuration Debug \
  -destination "$destination" -derivedDataPath "$derived" -xcconfig "$xcconfig" "$@" build -quiet

app=$derived/Build/Products/Debug-$sdk/nuphos-ios.app
executable=$app/$(plutil -extract CFBundleExecutable raw "$app/Info.plist")
# grep reads all of nm's output: with pipefail, grep -q stopping early would fail nm.
nm -gU "$executable" | grep -c ' _nr_init$' > /dev/null || die "the runtime is not linked into $executable"

log "embedding the shell"
mkdir -p "$app/Frameworks"
for framework in "$bundle/Frameworks"/*.framework; do
  rm -rf "$app/Frameworks/$(basename "$framework")"
  cp -R "$framework" "$app/Frameworks/"
done
cp "$bundle/commandDictionary.plist" "$app/"

# Sign again with whatever Xcode signed the app with: an identity on a device build, ad hoc
# ("-") on the simulator.
identity=$(codesign -dvv "$app" 2>&1 | sed -n 's/^Authority=//p' | head -1)
identity=${identity:--}
entitlements=$(mktemp)
trap 'rm -f "$entitlements"' EXIT
codesign -d --entitlements - --xml "$app" > "$entitlements" 2>/dev/null || true
for framework in "$app/Frameworks"/*.framework; do
  codesign -s "$identity" -f --timestamp=none "$framework" > /dev/null
done
if [ -s "$entitlements" ]; then
  codesign -s "$identity" -f --timestamp=none --entitlements "$entitlements" "$app"
else
  codesign -s "$identity" -f --timestamp=none "$app"
fi
codesign --verify --deep --strict "$app"
log "app: $app ($(du -sh "$app" | cut -f1))"

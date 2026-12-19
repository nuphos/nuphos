#!/bin/bash
# The desktop's WebRTC viewer (#7718): the Go package in apps/android/rtcview, which the Android app
# binds too, bound by gomobile into Rtcview.framework for the platform and archs Xcode is building.
# The app target's first build phase runs it, before Swift looks for the framework. Go must be installed; gomobile and gobind are the
# versions rtcview's go.mod pins. A platform gomobile cannot target (visionOS) gets no framework,
# and the app there keeps the desktop on its WebSocket alone.
set -euo pipefail
case "$PLATFORM_NAME" in
  iphoneos) platform=ios ;;
  iphonesimulator) platform=iossimulator ;;
  macosx) platform=$([ "${IS_MACCATALYST:-NO}" = YES ] && echo maccatalyst || echo macos) ;;
  *) exit 0 ;;
esac
targets=()
for arch in $ARCHS; do
  case "$arch" in
    arm64) targets+=("$platform/arm64") ;;
    x86_64) targets+=("$platform/amd64") ;;
  esac
done
# Xcode run from the Dock has none of a shell's PATH.
export PATH="$PATH:/opt/homebrew/bin:/usr/local/go/bin:/usr/local/bin"
command -v go > /dev/null || { echo "error: Go is needed to build the desktop's WebRTC viewer (https://go.dev/dl)"; exit 1; }
module="$SRCROOT/../android/rtcview"
out="$CONFIGURATION_TEMP_DIR/rtcview"
work="$CONFIGURATION_TEMP_DIR/rtcview-bind"
# Xcode runs this every build; the bind runs again only when the archs or the package changed.
stamp="$ARCHS $(cat "$module"/go.mod "$module"/go.sum "$module"/*.go | shasum)"
[ "$(cat "$out/stamp" 2> /dev/null)" = "$stamp" ] && exit 0
rm -rf "$work" "$out"
mkdir -p "$work/bin" "$out"
cd "$module"
# Xcode's own build settings in the environment (SDKROOT, the deployment targets) would reach
# the C compiler gomobile runs for each target, so it gets a plain one.
clean=(env -i HOME="$HOME" PATH="$work/bin:$PATH" DEVELOPER_DIR="${DEVELOPER_DIR:-}" GOFLAGS="${GOFLAGS:-}" GOPROXY="${GOPROXY:-}")
"${clean[@]}" go build -o "$work/bin" golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind
# -checklinkname=0 as for Android: Pion's network interface listing links to a standard library internal.
IFS=,
"${clean[@]}" gomobile bind -target="${targets[*]}" -iosversion="${IPHONEOS_DEPLOYMENT_TARGET:-18.0}" \
  -trimpath -ldflags="-s -w -checklinkname=0" -o "$work/Rtcview.xcframework" .
unset IFS
# One platform, so one slice.
cp -R "$work"/Rtcview.xcframework/*/Rtcview.framework "$out/"
rm -rf "$work"
echo "$stamp" > "$out/stamp"

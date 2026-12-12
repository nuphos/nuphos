#!/bin/bash
# Builds ripgrep (version pinned in upstream.env) as an ios_system command framework,
# rg.framework, for iOS arm64 device and arm64 simulator:
#   - patches/ripgrep/ripgrep.diff builds ripgrep as a staticlib that exports rg_main and runs
#     in-process: streams and argv come from the command thread, and it never exits the process.
#   - The staticlib is linked into a dynamic framework against ios_system, exporting only
#     rg_main (registered in package.sh).
# Needs the pinned Rust toolchain and iOS targets (setup-toolchain.sh).
# Output: $NET/<sdk>/rg.framework and $NET/rg.xcframework.
set -euo pipefail
source "$(dirname "$0")/common.sh"
[ -d "$DASH_OUT/ios_system-iphoneos-arm64.framework" ] || bash "$(dirname "$0")/build-dash.sh"

tarball=$(fetch "https://github.com/BurntSushi/ripgrep/archive/refs/tags/$RIPGREP_VERSION.tar.gz" \
  "$RIPGREP_SHA256" "ripgrep-$RIPGREP_VERSION.tar.gz")
src=$NET/src/ripgrep-$RIPGREP_VERSION
if [ ! -f "$src/.ios-patched" ]; then
  rm -rf "$src"; mkdir -p "$NET/src"; tar -xzf "$tarball" -C "$NET/src"
  patch -s -p1 -d "$src" < "$PATCHES/ripgrep/ripgrep.diff"
  touch "$src/.ios-patched"
fi

for sdk in $SLICES; do
  slice_env "$sdk"
  case $sdk in iphoneos) target=aarch64-apple-ios;; *) target=aarch64-apple-ios-sim;; esac
  link=$(ios_system_link_dir "$sdk")
  log "ripgrep $RIPGREP_VERSION: $sdk"
  (cd "$src" && IPHONEOS_DEPLOYMENT_TARGET=$IOS_MIN cargo +"$RUST_VERSION" build --locked --lib \
    --release --target "$target" --config profile.release.debug=0 --target-dir "$NET/$sdk/build-ripgrep") \
    > "$NET/$sdk/ripgrep.log" 2>&1 || { tail -40 "$NET/$sdk/ripgrep.log"; die "ripgrep build failed ($sdk)"; }
  fw=$NET/$sdk/rg.framework
  rm -rf "$fw"; mkdir -p "$fw"
  $CC -dynamiclib -Wl,-force_load,"$NET/$sdk/build-ripgrep/$target/release/librg_ios.a" \
    -F"$link" -framework ios_system -Wl,-exported_symbol,_rg_main -Wl,-dead_strip -Wl,-S -Wl,-x \
    -install_name @rpath/rg.framework/rg -o "$fw/rg"
  framework_plist "$fw" rg "$RIPGREP_VERSION"
  cp "$src/LICENSE-MIT" "$fw/LICENSE-MIT.ripgrep"
  cp "$src/UNLICENSE" "$fw/UNLICENSE.ripgrep"
  codesign -s - -f "$fw" >/dev/null 2>&1
  nm -gU "$fw/rg" | grep ' T _rg_main$' >/dev/null || die "rg ($sdk) does not export rg_main"
  if nm -u "$fw/rg" | grep -E '^_(__stdoutp|__stderrp|__stdinp|printf|puts|putchar|vprintf)$'; then
    die "rg ($sdk) still uses the process-wide stdio streams"
  fi
done

rm -rf "$NET/rg.xcframework"
xcodebuild -create-xcframework -framework "$NET/iphoneos/rg.framework" \
  -framework "$NET/iphonesimulator/rg.framework" -output "$NET/rg.xcframework" >/dev/null
log "done: $NET/rg.xcframework (ripgrep $RIPGREP_VERSION)"

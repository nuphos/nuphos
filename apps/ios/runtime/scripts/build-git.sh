#!/bin/bash
# Builds git for the in-process shell: lg2.framework (registered as `git` and `lg2`) for iOS arm64
# device and arm64 simulator.
#   - Library: upstream libgit2 release (LIBGIT2_VERSION in upstream.env). HTTPS through Secure
#     Transport (iOS trust store, no CA bundle), SSH through build-libssh2.sh's libssh2. The
#     library is compiled with patches/ios-stdio.h force-included, because a few paths
#     (diff printing, describe tracing) write to the process stdout/stderr.
#   - Command frontend: lg2 from holzschu/libgit2 (examples/ at LG2_REV), the a-Shell port that
#     adds branch, pull, rebase, reset, rm, submodule, worktree and credential prompts to
#     upstream's examples. patches/lg2/lg2.diff replaces the HTTPS password prompt with the
#     app's credential (src/git_credential.rs). It binds stdio through ios_system's ios_error.h plus the shim
#     (ios_error.h leaves puts and some printf paths on the process stdout).
#   - USE_THREADS=OFF as in holzschu's build: no worker threads left behind when a command
#     thread is interrupted.
# Output: $NET/<sdk>/lg2.framework and $NET/lg2.xcframework.
set -euo pipefail
source "$(dirname "$0")/common.sh"
[ -d "$NET/libssh2.xcframework" ] || bash "$(dirname "$0")/build-libssh2.sh"
[ -d "$DASH_OUT/ios_system-iphoneos-arm64.framework" ] || bash "$(dirname "$0")/build-dash.sh"
SHIM=$PATCHES/ios-stdio.h
IOS_HEADERS=$DASH_SRC/.build/dash-xcframeworks/source/ios_system   # ios_error.h

lib_tar=$(fetch "https://github.com/libgit2/libgit2/archive/refs/tags/v$LIBGIT2_VERSION.tar.gz" "$LIBGIT2_SHA256" "libgit2-$LIBGIT2_VERSION.tar.gz")
fe_tar=$(fetch "https://github.com/holzschu/libgit2/archive/$LG2_REV.tar.gz" "$LG2_SHA256" "lg2-$LG2_REV.tar.gz")
src=$NET/src/libgit2-$LIBGIT2_VERSION
fe=$NET/src/lg2-$LG2_REV
[ -f "$src/CMakeLists.txt" ] || { mkdir -p "$src"; tar -xzf "$lib_tar" -C "$src" --strip-components=1; }
[ -f "$fe/examples/lg2.c" ] || { mkdir -p "$fe"; tar -xzf "$fe_tar" -C "$fe" --strip-components=1 "libgit2-$LG2_REV/examples"; }
# patches/lg2/lg2.diff: HTTPS credentials come from the app (nuphos_git_credential) instead of a
# prompt, and an invalid TLS certificate is refused without asking.
if [ ! -f "$fe/.ios-patched" ]; then
  patch -s -p1 -d "$fe" < "$PATCHES/lg2/lg2.diff"
  touch "$fe/.ios-patched"
fi

for sdk in $SLICES; do
  slice_env "$sdk"
  link=$(ios_system_link_dir "$sdk")
  build=$NET/$sdk/build-libgit2
  log "libgit2 $LIBGIT2_VERSION + lg2 $(echo "$LG2_REV" | cut -c1-10): $sdk"
  rm -rf "$build"
  (
    # Hide the host's pkg-config files (Homebrew's libssh2 on CI runners) so libgit2 uses the
    # iOS libssh2 given below.
    export PKG_CONFIG_LIBDIR=$build/no-pkgconfig PKG_CONFIG_PATH=
    # Configure without the shim (it would break the feature probes), then build with it.
    cmake -S "$src" -B "$build" -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT="$SDK" \
      -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET="$IOS_MIN" -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_CLI=OFF -DBUILD_EXAMPLES=OFF \
      -DUSE_HTTPS=SecureTransport -DUSE_SSH=libssh2 -DUSE_THREADS=OFF -DUSE_GSSAPI=OFF \
      -DREGEX_BACKEND=builtin -DUSE_HTTP_PARSER=builtin \
      -DLIBSSH2_INCLUDE_DIR="$NET/$sdk/libssh2.framework/Headers" \
      -DLIBSSH2_LIBRARY="$NET/$sdk/libssh2.framework/libssh2" \
      -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY
    cmake "$build" -DCMAKE_C_FLAGS="-include $SHIM"
    cmake --build "$build" --parallel "$JOBS"
  ) > "$NET/$sdk/libgit2.log" 2>&1 || { tail -40 "$NET/$sdk/libgit2.log"; die "libgit2 build failed ($sdk)"; }
  grep -E '^ \* (HTTPS|SSH|Threads)' "$NET/$sdk/libgit2.log" | sed 's/^/ /' || true
  objs=$NET/$sdk/build-lg2; rm -rf "$objs"; mkdir -p "$objs"
  for f in "$fe"/examples/*.c; do
    $CC -O2 -fPIC -include "$SHIM" -I"$IOS_HEADERS" -I"$src/include" -I"$build/gen_headers" \
      -I"$NET/$sdk/libssh2.framework/Headers" -c "$f" -o "$objs/$(basename "$f" .c).o" \
      2>>"$NET/$sdk/lg2.log" || { tail -20 "$NET/$sdk/lg2.log"; die "lg2 $(basename "$f") failed ($sdk)"; }
  done
  fw=$NET/$sdk/lg2.framework
  rm -rf "$fw"; mkdir -p "$fw"
  $CC -dynamiclib "$objs"/*.o "$build/libgit2.a" \
    -F"$NET/$sdk" -framework libssh2 -framework openssl -F"$link" -framework ios_system \
    -framework Security -framework CoreFoundation -lz -liconv \
    -install_name @rpath/lg2.framework/lg2 -o "$fw/lg2"
  framework_plist "$fw" lg2 "$LIBGIT2_VERSION"
  cp "$src/COPYING" "$fw/LICENSE.libgit2"
  codesign -s - -f "$fw" >/dev/null 2>&1
  nm -gU "$fw/lg2" | grep ' T _main$' >/dev/null || die "lg2 ($sdk) does not export main"
  if nm -u "$fw/lg2" | grep -E '^_(__stdoutp|__stderrp|__stdinp|printf|puts|putchar|vprintf)$'; then die "lg2 ($sdk) still uses the process-wide stdio streams"; fi
done

rm -rf "$NET/lg2.xcframework"
xcodebuild -create-xcframework -framework "$NET/iphoneos/lg2.framework" \
  -framework "$NET/iphonesimulator/lg2.framework" -output "$NET/lg2.xcframework" >/dev/null
log "done: $NET/lg2.xcframework (libgit2 $LIBGIT2_VERSION, lg2 frontend $LG2_REV)"

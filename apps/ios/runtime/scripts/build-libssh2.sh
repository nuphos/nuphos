#!/bin/bash
# Builds libssh2 (version pinned in upstream.env) for iOS arm64 device and arm64 simulator
# against build-openssl.sh's OpenSSL, as libssh2.framework (install name
# @rpath/libssh2.framework/libssh2, loading @rpath/openssl.framework/openssl), the drop-in
# replacement for ios_system's libssh2 1.9 that curl and lg2 load. Output: $NET/libssh2.xcframework.
set -euo pipefail
source "$(dirname "$0")/common.sh"
[ -d "$NET/openssl.xcframework" ] || bash "$(dirname "$0")/build-openssl.sh"

tarball=$(fetch "https://libssh2.org/download/libssh2-$LIBSSH2_VERSION.tar.xz" "$LIBSSH2_SHA256")
src=$NET/src/libssh2-$LIBSSH2_VERSION
[ -f "$src/configure" ] || { mkdir -p "$NET/src"; tar -xJf "$tarball" -C "$NET/src"; }

for sdk in $SLICES; do
  slice_env "$sdk"
  build=$NET/$sdk/build-libssh2
  log "libssh2 $LIBSSH2_VERSION: $sdk"
  rm -rf "$build"; mkdir -p "$build"
  (
    cd "$build"
    CC="$CC" CFLAGS="-O2 -fPIC" "$src/configure" --host=aarch64-apple-darwin --prefix="$PREFIX" \
      --disable-shared --enable-static --disable-examples-build --disable-tests --disable-docker-tests \
      --with-crypto=openssl --with-libssl-prefix="$PREFIX" --with-libz
    make -j"$JOBS" -C src
    make -C src install
    make install-includeHEADERS
  ) > "$NET/$sdk/libssh2.log" 2>&1 || { tail -40 "$NET/$sdk/libssh2.log"; die "libssh2 build failed ($sdk)"; }
  fw=$NET/$sdk/libssh2.framework
  rm -rf "$fw"; mkdir -p "$fw/Headers"
  $CC -dynamiclib -Wl,-all_load "$PREFIX/lib/libssh2.a" -F"$NET/$sdk" -framework openssl -lz \
    -install_name @rpath/libssh2.framework/libssh2 -o "$fw/libssh2"
  cp "$PREFIX"/include/libssh2*.h "$fw/Headers/"
  framework_plist "$fw" libssh2 "$LIBSSH2_VERSION"
  cp "$src/COPYING" "$fw/LICENSE.libssh2"
  codesign -s - -f "$fw" >/dev/null 2>&1
  nm -gU "$fw/libssh2" | grep ' T _libssh2_session_init_ex$' >/dev/null || die "libssh2.framework ($sdk) incomplete"
  otool -L "$fw/libssh2" | grep '@rpath/openssl.framework/openssl' >/dev/null || die "libssh2 does not load openssl.framework"
done

rm -rf "$NET/libssh2.xcframework"
xcodebuild -create-xcframework -framework "$NET/iphoneos/libssh2.framework" \
  -framework "$NET/iphonesimulator/libssh2.framework" -output "$NET/libssh2.xcframework" >/dev/null
log "done: $NET/libssh2.xcframework (libssh2 $LIBSSH2_VERSION)"

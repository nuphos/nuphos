#!/bin/bash
# Builds OpenSSL (version pinned in upstream.env, LTS line) from the release tarball for iOS
# arm64 device and arm64 simulator, and packages libssl + libcrypto as one dynamic
# openssl.framework (install name @rpath/openssl.framework/openssl, the name ios_system's
# libssh2, curl_ios and lg2 already load), plus $NET/openssl.xcframework.
# Static libraries and headers stay in $NET/<sdk>/prefix for build-libssh2.sh and build-curl.sh.
set -euo pipefail
source "$(dirname "$0")/common.sh"

tarball=$(fetch "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL_VERSION/openssl-$OPENSSL_VERSION.tar.gz" "$OPENSSL_SHA256")
src=$NET/src/openssl-$OPENSSL_VERSION
[ -f "$src/Configure" ] || { mkdir -p "$NET/src"; tar -xzf "$tarball" -C "$NET/src"; }

for sdk in $SLICES; do
  slice_env "$sdk"
  target=ios64-xcrun; minflag=-mios-version-min=$IOS_MIN
  [ "$sdk" = iphonesimulator ] && { target=iossimulator-arm64-xcrun; minflag=-mios-simulator-version-min=$IOS_MIN; }
  build=$NET/$sdk/build-openssl
  if [ "$(cat "$PREFIX/.openssl" 2>/dev/null)" != "$OPENSSL_VERSION-$IOS_MIN" ]; then
    log "openssl $OPENSSL_VERSION: configuring $target"
    rm -rf "$build"; mkdir -p "$build" "$PREFIX"
    (
      cd "$build"
      "$src/Configure" "$target" no-shared no-tests no-docs no-apps no-module no-engine no-async \
        "$minflag" --prefix="$PREFIX" --openssldir=/etc/ssl --libdir=lib
      make -j"$JOBS" build_libs
      make install_dev
    ) > "$NET/$sdk/openssl.log" 2>&1 || { tail -40 "$NET/$sdk/openssl.log"; die "openssl build failed ($sdk)"; }
    echo "$OPENSSL_VERSION-$IOS_MIN" > "$PREFIX/.openssl"
  fi
  fw=$NET/$sdk/openssl.framework
  rm -rf "$fw"; mkdir -p "$fw/Headers"
  $CC -dynamiclib -Wl,-all_load "$PREFIX/lib/libssl.a" "$PREFIX/lib/libcrypto.a" \
    -install_name @rpath/openssl.framework/openssl -o "$fw/openssl"
  cp -R "$PREFIX/include/openssl/." "$fw/Headers/"
  framework_plist "$fw" openssl "$OPENSSL_VERSION"
  cp "$src/LICENSE.txt" "$fw/LICENSE.openssl"
  codesign -s - -f "$fw" >/dev/null 2>&1
  nm -gU "$fw/openssl" | grep ' T _SSL_CTX_new$' >/dev/null || die "openssl.framework ($sdk) lacks SSL_CTX_new"
done

rm -rf "$NET/openssl.xcframework"
xcodebuild -create-xcframework -framework "$NET/iphoneos/openssl.framework" \
  -framework "$NET/iphonesimulator/openssl.framework" -output "$NET/openssl.xcframework" >/dev/null
log "done: $NET/openssl.xcframework (OpenSSL $OPENSSL_VERSION)"

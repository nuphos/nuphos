#!/bin/bash
# Builds curl (version pinned in upstream.env) as an ios_system command framework,
# curl_ios.framework, for iOS arm64 device and arm64 simulator:
#   - TLS: OpenSSL from build-openssl.sh, certificates verified by the iOS trust store
#     (--with-apple-sectrust), so no CA bundle file is needed.
#   - SSH (scp/sftp): libssh2 from build-libssh2.sh.
#   - Runs in-process: patches/ios-stdio.h is force-included into every source
#     file (streams, fds 0-2, getenv, exit go to the command thread) and patches/curl/curl.diff
#     makes the tool's globals thread-local. Entry point: main (registered in package.sh).
# Links dynamically against ios_system, openssl and libssh2 frameworks (shared with lg2).
# Output: $NET/<sdk>/curl_ios.framework and $NET/curl_ios.xcframework.
set -euo pipefail
source "$(dirname "$0")/common.sh"
[ -d "$NET/libssh2.xcframework" ] || bash "$(dirname "$0")/build-libssh2.sh"
[ -d "$DASH_OUT/ios_system-iphoneos-arm64.framework" ] || bash "$(dirname "$0")/build-dash.sh"
SHIM=$PATCHES/ios-stdio.h

tarball=$(fetch "https://curl.se/download/curl-$CURL_VERSION.tar.xz" "$CURL_SHA256")
src=$NET/src/curl-$CURL_VERSION
if [ ! -f "$src/.ios-patched" ]; then
  rm -rf "$src"; mkdir -p "$NET/src"; tar -xJf "$tarball" -C "$NET/src"
  patch -s -p1 -d "$src" < "$PATCHES/curl/curl.diff"
  touch "$src/.ios-patched"
fi

for sdk in $SLICES; do
  slice_env "$sdk"
  link=$(ios_system_link_dir "$sdk")
  build=$NET/$sdk/build-curl
  log "curl $CURL_VERSION: $sdk"
  rm -rf "$build"; mkdir -p "$build"
  (
    cd "$build"
    CC="$CC" CFLAGS="-O2 -fPIC" CPPFLAGS="-I$PREFIX/include" \
      LDFLAGS="-L$PREFIX/lib -F$link -framework ios_system" \
      "$src/configure" --host=aarch64-apple-darwin --prefix="$PREFIX" \
      --disable-shared --enable-static --disable-docs --disable-ldap --disable-ldaps \
      --with-openssl="$PREFIX" --with-libssh2="$PREFIX" --with-apple-sectrust --with-zlib \
      --without-ca-bundle --without-ca-path --without-ca-fallback \
      --without-libpsl --without-brotli --without-zstd --without-nghttp2 --without-libidn2
    # The shim only at compile time: in configure probes it would clash with test prototypes.
    make -j"$JOBS" CC="$CC -include $SHIM"
  ) > "$NET/$sdk/curl.log" 2>&1 || { tail -40 "$NET/$sdk/curl.log"; die "curl build failed ($sdk)"; }
  grep -E 'SSL:|SSH:|CA cert|Apple SecTrust|ca cert' "$NET/$sdk/curl.log" | sed 's/^ */  /' || true
  fw=$NET/$sdk/curl_ios.framework
  rm -rf "$fw"; mkdir -p "$fw"
  $CC -dynamiclib $(find "$build/src" -name "curl-*.o") "$build/lib/.libs/libcurl.a" \
    -F"$NET/$sdk" -framework openssl -framework libssh2 -F"$link" -framework ios_system \
    -framework Security -framework CoreFoundation -framework SystemConfiguration -lz \
    -install_name @rpath/curl_ios.framework/curl_ios -o "$fw/curl_ios"
  framework_plist "$fw" curl_ios "$CURL_VERSION"
  cp "$src/COPYING" "$fw/LICENSE.curl"
  codesign -s - -f "$fw" >/dev/null 2>&1
  nm -gU "$fw/curl_ios" | grep ' T _main$' >/dev/null || die "curl_ios ($sdk) does not export main"
  if nm -u "$fw/curl_ios" | grep -E '^_(__stdoutp|__stderrp|__stdinp|printf|puts|putchar|vprintf)$'; then
    die "curl_ios ($sdk) still uses the process-wide stdio streams"
  fi
done

rm -rf "$NET/curl_ios.xcframework"
xcodebuild -create-xcframework -framework "$NET/iphoneos/curl_ios.framework" \
  -framework "$NET/iphonesimulator/curl_ios.framework" -output "$NET/curl_ios.xcframework" >/dev/null
log "done: $NET/curl_ios.xcframework (curl $CURL_VERSION)"

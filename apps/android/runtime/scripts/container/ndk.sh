#!/bin/sh
# In $NDK_IMAGE (linux/amd64): curl, git, git-remote-http and openab for aarch64 Android, linked against
# bionic (libc, libm, libdl) only, so DNS goes through Android's resolver; every other dependency is
# static. 16 KB ELF alignment. Writes /work/out/arm64-v8a/lib*.so and /work/out/licenses/.
# Steps (default: all): ndk zlib openssl nghttp2 libssh2 curl mbedtls gitcurl expat git openab
# Git is GPL-2.0-only, so it links its own libcurl, built with Mbed TLS instead of OpenSSL and
# installed into a separate prefix (G); the curl executable keeps OpenSSL.
# The NDK, the build trees and the static prefix stay inside the container: the NDK has headers whose
# names differ only in case, and /work may be a case-insensitive host directory (macOS).
set -eu
. /runtime/upstream.env

apt-get update -qq >/dev/null
apt-get install -y -qq --no-install-recommends bzip2 cmake make perl pkg-config unzip xz-utils >/dev/null

NDK=/opt/android-ndk-r30
TC=$NDK/toolchains/llvm/prebuilt/linux-x86_64
P=/build/prefix
G=/build/prefix-git
B=/build
J=/work/out/arm64-v8a
L=/work/out/licenses
HOST=aarch64-linux-android
export CC=$TC/bin/$HOST$ANDROID_API-clang CXX=$TC/bin/$HOST$ANDROID_API-clang++
export AR=$TC/bin/llvm-ar RANLIB=$TC/bin/llvm-ranlib STRIP=$TC/bin/llvm-strip NM=$TC/bin/llvm-nm
export ANDROID_NDK_ROOT=$NDK ANDROID_NDK_HOME=$NDK
export CFLAGS="-O2 -fPIC" CPPFLAGS="-I$P/include" LDFLAGS="-L$P/lib -Wl,-z,max-page-size=16384"
export PKG_CONFIG_PATH=$P/lib/pkgconfig PKG_CONFIG_LIBDIR=$P/lib/pkgconfig
mkdir -p "$B" "$J" "$L"

unpack() { # <tarball in /work/downloads> <dir> -> cd into a fresh tree
  rm -rf "${B:?}/$2"; tar -xf "/work/downloads/$1" -C "$B"; cd "$B/$2"
}
license() { # <component> <file...>
  c=$1; shift; mkdir -p "$L/$c"; cp "$@" "$L/$c/"
}

step_ndk() {
  [ -f "$NDK/source.properties" ] && grep -q "Pkg.Revision = $NDK_VERSION" "$NDK/source.properties" && return
  unzip -q /work/downloads/android-ndk-r30-linux.zip -d /opt
  grep -q "Pkg.Revision = $NDK_VERSION" "$NDK/source.properties"
}

step_zlib() {
  rm -rf "$P"; mkdir -p "$P"
  unpack "zlib-$ZLIB_VERSION.tar.gz" "zlib-$ZLIB_VERSION"
  CHOST=$HOST ./configure --static --prefix="$P" >/dev/null
  make -j"$JOBS" libz.a >/dev/null && make install >/dev/null
  license zlib LICENSE
}

step_openssl() {
  unpack "openssl-$OPENSSL_VERSION.tar.gz" "openssl-$OPENSSL_VERSION"
  # OPENSSLDIR only locates openssl.cnf; the CA bundle comes from SSL_CERT_FILE at run time.
  PATH=$TC/bin:$PATH ./Configure android-arm64 no-shared no-tests no-docs no-module zlib \
    --with-zlib-include="$P/include" --with-zlib-lib="$P/lib" \
    --prefix="$P" --libdir=lib --openssldir=/nonexistent/nuphos-openssl >/dev/null
  PATH=$TC/bin:$PATH make -j"$JOBS" >/dev/null && make install_sw >/dev/null
  license openssl LICENSE.txt
}

step_nghttp2() {
  unpack "nghttp2-$NGHTTP2_VERSION.tar.xz" "nghttp2-$NGHTTP2_VERSION"
  ./configure --host=$HOST --prefix="$P" --enable-lib-only --disable-shared --enable-static >/dev/null
  make -j"$JOBS" >/dev/null && make install >/dev/null
  license nghttp2 COPYING
}

step_libssh2() {
  unpack "libssh2-$LIBSSH2_VERSION.tar.gz" "libssh2-$LIBSSH2_VERSION"
  ./configure --host=$HOST --prefix="$P" --disable-shared --enable-static --with-crypto=openssl \
    --with-libssl-prefix="$P" --with-libz --disable-examples-build --disable-docker-tests >/dev/null
  make -j"$JOBS" >/dev/null && make install >/dev/null
  license libssh2 COPYING
}

step_curl() {
  unpack "curl-$CURL_VERSION.tar.xz" "curl-$CURL_VERSION"
  # No compiled-in CA path: with --with-ca-fallback libcurl uses OpenSSL's default verify paths,
  # which honor SSL_CERT_FILE (the runtime points it at the Android system roots).
  LIBS="-lssh2 -lnghttp2 -lssl -lcrypto -lz" \
  ./configure --host=$HOST --prefix="$P" --disable-shared --enable-static \
    --with-openssl="$P" --with-nghttp2="$P" --with-libssh2="$P" --with-zlib="$P" \
    --without-libpsl --without-brotli --without-zstd --without-libidn2 --without-librtmp \
    --disable-ldap --disable-ldaps --disable-docs --disable-manual \
    --without-ca-bundle --without-ca-path --with-ca-fallback >/dev/null
  make -j"$JOBS" >/dev/null && make install >/dev/null
  # The OpenSSL curl must fail the check that git passes, so the check is known to work.
  if sh /runtime/scripts/check_no_openssl.sh "$NM" "$P/bin/curl" >/dev/null 2>&1; then
    echo "check_no_openssl.sh does not detect OpenSSL in curl" >&2; exit 1
  fi
  "$STRIP" --strip-unneeded -o "$J/libcurlcli.so" "$P/bin/curl"
  license curl COPYING
}

step_mbedtls() {
  rm -rf "$G"; mkdir -p "$G"
  unpack "mbedtls-$MBEDTLS_VERSION.tar.bz2" "mbedtls-$MBEDTLS_VERSION"
  # The default configuration (TLS 1.2 and 1.3); the release tarball carries the generated sources.
  cmake -S . -B out -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
    -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM="android-$ANDROID_API" -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_INSTALL_PREFIX="$G" -DCMAKE_INSTALL_LIBDIR=lib -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
    -DUSE_STATIC_MBEDTLS_LIBRARY=ON -DUSE_SHARED_MBEDTLS_LIBRARY=OFF \
    -DENABLE_PROGRAMS=OFF -DENABLE_TESTING=OFF -DMBEDTLS_FATAL_WARNINGS=OFF >/dev/null
  cmake --build out -j"$JOBS" >/dev/null && cmake --install out >/dev/null
  license mbedtls LICENSE
}

step_gitcurl() {
  # The same curl source as step_curl, for git only: Mbed TLS, no OpenSSL and no libssh2 (git's
  # HTTP transport does not use SSH). No compiled-in CA path: git passes GIT_SSL_CAINFO (the
  # runtime points it at the Android system roots) as CURLOPT_CAINFO, and without it verification
  # fails. Mbed TLS has no default verify paths, so there is no --with-ca-fallback.
  unpack "curl-$CURL_VERSION.tar.xz" "curl-$CURL_VERSION"
  CPPFLAGS="-I$G/include -I$P/include" LDFLAGS="-L$G/lib -L$P/lib -Wl,-z,max-page-size=16384" \
  LIBS="-lnghttp2 -lz" \
  ./configure --host=$HOST --prefix="$G" --disable-shared --enable-static \
    --with-mbedtls="$G" --without-openssl --without-libssh2 --with-nghttp2="$P" --with-zlib="$P" \
    --without-libpsl --without-brotli --without-zstd --without-libidn2 --without-librtmp \
    --disable-ldap --disable-ldaps --disable-docs --disable-manual \
    --without-ca-bundle --without-ca-path >/dev/null
  if ! grep -q '^#define USE_MBEDTLS 1' lib/curl_config.h || grep -q '^#define USE_OPENSSL 1' lib/curl_config.h; then
    echo "git's libcurl is not configured with Mbed TLS only" >&2; exit 1
  fi
  make -j"$JOBS" -C lib >/dev/null && make -C lib install >/dev/null && make -C include install >/dev/null
}

step_expat() {
  unpack "expat-$EXPAT_VERSION.tar.xz" "expat-$EXPAT_VERSION"
  ./configure --host=$HOST --prefix="$P" --disable-shared --enable-static \
    --without-docbook --without-examples --without-tests --without-xmlwf >/dev/null
  make -j"$JOBS" >/dev/null && make install >/dev/null
  license expat COPYING
}

step_git() {
  unpack "git-$GIT_VERSION.tar.xz" "git-$GIT_VERSION"
  # Git's own build scripts run with the host /bin/sh; the binary must spawn Android's /system/bin/sh.
  sed -i "s|^BASIC_CFLAGS += -DSHELL_PATH=.*|BASIC_CFLAGS += -DSHELL_PATH='\"/system/bin/sh\"'|" Makefile
  # Bionic has no pthread cancellation, and Android never cancels threads, so make it a no-op.
  sed -i '/^#include "git-compat-util.h"/a\
#ifdef __ANDROID__\
#define PTHREAD_CANCEL_DISABLE 0\
#define pthread_setcancelstate(s, o) ((void)(s), (o) ? (*(int *)(o) = 0) : 0, 0)\
#endif' run-command.c
  make -j"$JOBS" CC="$CC" AR="$AR" uname_S=Linux uname_O=Android uname_M=aarch64 uname_R=6 uname_P=aarch64 \
    prefix=/nonexistent/nuphos-git SHELL_PATH=/bin/sh \
    NO_GETTEXT=1 NO_PERL=1 NO_PYTHON=1 NO_TCLTK=1 NO_RUST=1 PTHREAD_LIBS= NO_GECOS_IN_PWENT=YesPlease \
    NO_INSTALL_HARDLINKS=1 NO_REGEX=NeedsStartEnd \
    NO_OPENSSL=1 CURLDIR="$G" CURL_LDFLAGS="-lcurl -lmbedtls -lmbedx509 -lmbedcrypto -lnghttp2 -lz" \
    CURL_CONFIG=/bin/false EXPATDIR="$P" ZLIB_PATH="$P" \
    CFLAGS="$CFLAGS -I$G/include $CPPFLAGS" LDFLAGS="-L$G/lib $LDFLAGS" \
    git git-remote-http >/dev/null
  # Symbol-level check on the unstripped programs: no OpenSSL, and Mbed TLS in git-remote-http.
  sh /runtime/scripts/check_no_openssl.sh "$NM" git
  sh /runtime/scripts/check_no_openssl.sh "$NM" git-remote-http mbedtls
  "$STRIP" --strip-unneeded -o "$J/libgit.so" git
  "$STRIP" --strip-unneeded -o "$J/libgitremotehttp.so" git-remote-http
  license git COPYING LGPL-2.1
}

step_openab() {
  # The repository's apps/runtime/openab (see upstream.env), without any local target directory.
  rm -rf "$B/openab"; mkdir -p "$B/openab"
  tar -C /openab --exclude=./target -cf - . | tar -xf - -C "$B/openab"; cd "$B/openab"
  rustup toolchain install "$OPENAB_RUST_VERSION" --profile minimal --target $HOST >/dev/null 2>&1
  # aws-lc-sys builds its own sources; keep the curl/git prefix out of its include and library paths.
  unset CPPFLAGS LDFLAGS PKG_CONFIG_PATH PKG_CONFIG_LIBDIR
  # Map the container paths away so the binary carries none of them.
  map_c="-ffile-prefix-map=$B/openab=openab -ffile-prefix-map=$CARGO_HOME/registry/src=crates"
  map_rs="--remap-path-prefix=$B/openab=openab --remap-path-prefix=$CARGO_HOME/registry/src=crates --remap-path-prefix=$RUSTUP_HOME=rustup"
  CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$CC \
  CC_aarch64_linux_android=$CC CXX_aarch64_linux_android=$CXX AR_aarch64_linux_android=$AR \
  CFLAGS_aarch64_linux_android="$CFLAGS $map_c" CXXFLAGS_aarch64_linux_android="$CFLAGS $map_c" \
  RUSTFLAGS="-C link-arg=-Wl,-z,max-page-size=16384 -C strip=symbols $map_rs" \
    cargo "+$OPENAB_RUST_VERSION" build --release --locked -j "$JOBS" --target $HOST --features "$OPENAB_FEATURES"
  cp target/$HOST/release/openab "$J/libopenab.so"
  license openab LICENSE
}

[ $# -gt 0 ] || set -- ndk zlib openssl nghttp2 libssh2 curl mbedtls gitcurl expat git openab
for s in "$@"; do
  echo "== $s $(date +%T)"
  ( "step_$s" )
done

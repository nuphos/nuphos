#!/bin/sh
# In $NDK_IMAGE (linux/amd64): Node.js for aarch64 Android from the official source tarball, with
# NDK r30 at API $ANDROID_API and 16 KB ELF alignment. Writes /work/out/arm64-v8a/libnodeexec.so,
# libc++_shared_so.so (the NDK's libc++, which node links dynamically) and /work/out/licenses/.
#
# How it differs from a plain `./android-configure`:
#   - The same environment android-configure sets up (NDK clang, GYP_DEFINES), applied here directly so
#     the host toolchain and the extra flags below can be chosen.
#   - zlib and OpenSSL are built from the pins in upstream.env as static libraries and linked in, the
#     same versions and options as curl and git (ndk.sh). Node's --shared-* options only point it at
#     that prefix; with no .so there the linker takes the .a files.
#   - Node's android-patches/trap-handler.h.patch no longer applies to this version, so
#     node-trap-handler.py makes the equivalent change (see that file).
#   - configure.py lists the ICU sources in file system order, which differs between hosts;
#     node-sorted-sources.py sorts that list so the link order is the same everywhere.
#   - Host tools are built with the container's gcc; the host ICU tools are built first because gyp
#     misses that dependency when cross-compiling.
# The build tree stays inside the container, at fixed paths, so rebuilds give the same bytes. The
# binary keeps a few /build/prefix paths (OpenSSL's default module and engine directories, and the
# configure options in process.config); they are paths inside the build container, not on any host.
set -eu
. /runtime/upstream.env

apt-get update -qq >/dev/null
# Host tools also get -lssl/-lz from the shared-library options; give the host linker its own copies.
apt-get install -y -qq --no-install-recommends make perl python3 g++ xz-utils unzip file libssl-dev zlib1g-dev >/dev/null

NDK=/opt/android-ndk-r30
TC=$NDK/toolchains/llvm/prebuilt/linux-x86_64
P=/build/prefix
J=/work/out/arm64-v8a
L=/work/out/licenses
NODE=node-v$NODE_VERSION
mkdir -p /build "$J" "$L"

[ -f "$NDK/source.properties" ] || unzip -q /work/downloads/android-ndk-r30-linux.zip -d /opt
grep -q "Pkg.Revision = $NDK_VERSION" "$NDK/source.properties"

echo "== zlib + openssl $(date +%T)"
(
  export ANDROID_NDK_ROOT=$NDK CC=$TC/bin/aarch64-linux-android$ANDROID_API-clang AR=$TC/bin/llvm-ar RANLIB=$TC/bin/llvm-ranlib
  rm -rf "$P"; mkdir -p "$P"
  tar -xzf "/work/downloads/zlib-$ZLIB_VERSION.tar.gz" -C /build; cd "/build/zlib-$ZLIB_VERSION"
  CFLAGS="-O2 -fPIC" CHOST=aarch64-linux-android ./configure --static --prefix=$P >/dev/null
  make -j"$JOBS" libz.a >/dev/null && make install >/dev/null
  tar -xzf "/work/downloads/openssl-$OPENSSL_VERSION.tar.gz" -C /build; cd "/build/openssl-$OPENSSL_VERSION"
  # OPENSSLDIR only locates openssl.cnf; node reads its CA store from its own bundle or the
  # NODE_EXTRA_CA_CERTS / SSL_CERT_FILE the runtime sets.
  PATH=$TC/bin:$PATH ./Configure android-arm64 no-shared no-tests no-docs no-module zlib \
    --with-zlib-include=$P/include --with-zlib-lib=$P/lib \
    --prefix=$P --libdir=lib --openssldir=/nonexistent/nuphos-openssl >/dev/null
  PATH=$TC/bin:$PATH make -j"$JOBS" >/dev/null && make install_sw >/dev/null
)

echo "== configure $(date +%T)"
tar -xJf "/work/downloads/$NODE.tar.xz" -C /build
cd "/build/$NODE"
python3 /runtime/scripts/container/node-trap-handler.py deps/v8/src/trap-handler/trap-handler.h
python3 /runtime/scripts/container/node-sorted-sources.py configure.py
export CC_host=gcc CXX_host=g++ AR_host=ar LINK_host=g++
export PATH=$PATH:$TC/bin CC=$TC/bin/aarch64-linux-android$ANDROID_API-clang CXX=$TC/bin/aarch64-linux-android$ANDROID_API-clang++
export GYP_DEFINES="target_arch=arm64 v8_target_arch=arm64 android_target_arch=arm64 host_os=linux OS=android android_ndk_path=$NDK"
./configure --dest-cpu=arm64 --dest-os=android --cross-compiling \
  --shared-zlib --shared-zlib-includes=$P/include --shared-zlib-libpath=$P/lib \
  --shared-openssl --shared-openssl-includes=$P/include --shared-openssl-libpath=$P/lib >/dev/null

echo "== make $(date +%T)"
make -C out BUILDTYPE=Release -j"$JOBS" icupkg genccode >/dev/null
LDFLAGS="-Wl,-z,max-page-size=16384" make -j"$JOBS" >/build/make.log 2>&1 || { tail -60 /build/make.log; exit 1; }
echo "== done $(date +%T)"

"$TC/bin/llvm-strip" -o "$J/libnodeexec.so" out/Release/node
# node needs libc++_shared.so; the runtime resolves that name to libc++_shared_so.so.
cp "$TC/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so" "$J/libc++_shared_so.so"
mkdir -p "$L/node" "$L/libc++"
cp LICENSE "$L/node/"
cp "$TC/NOTICE" "$L/libc++/"

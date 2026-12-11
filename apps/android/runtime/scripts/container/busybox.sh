#!/bin/sh
# In $ALPINE_IMAGE (linux/arm64): static BusyBox with 16 KB ELF alignment -> /work/out/arm64-v8a/libbusybox.so and its applet list
set -eu
. /runtime/upstream.env
apk add --no-cache build-base linux-headers perl bzip2 >/dev/null
src=/work/build/busybox-$BUSYBOX_VERSION
rm -rf "$src"; mkdir -p /work/build /work/out/arm64-v8a /work/out/licenses/busybox
tar -xjf "/work/downloads/busybox-$BUSYBOX_VERSION.tar.bz2" -C /work/build
cd "$src"
make defconfig >/dev/null
sed -i -e 's/^# CONFIG_STATIC is not set/CONFIG_STATIC=y/' \
  -e 's/^CONFIG_TC=y/# CONFIG_TC is not set/' \
  -e 's/^CONFIG_FEATURE_SUID=y/# CONFIG_FEATURE_SUID is not set/' \
  -e 's/^CONFIG_SHA1_HWACCEL=y/# CONFIG_SHA1_HWACCEL is not set/' \
  -e 's/^CONFIG_SHA256_HWACCEL=y/# CONFIG_SHA256_HWACCEL is not set/' \
  -e 's/^CONFIG_WGET=y/# CONFIG_WGET is not set/' \
  -e 's/^CONFIG_SSL_CLIENT=y/# CONFIG_SSL_CLIENT is not set/' .config
yes "" | make oldconfig >/dev/null 2>&1 || true
make -j"$JOBS" SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" LDFLAGS="-Wl,-z,max-page-size=16384" >/dev/null
cp busybox /work/out/arm64-v8a/libbusybox.so
cp LICENSE /work/out/licenses/busybox/LICENSE
# The phone runtime links only the applets Android lacks (apps/android/runtime/phone/bundle.mjs).
./busybox --list > /work/out/busybox-applets.txt
# URLs are fetched with the bundled curl, so the build leaves out wget and ssl_client.
if grep -qxE 'wget|ssl_client' /work/out/busybox-applets.txt; then
  echo 'busybox.sh: the build still has wget or ssl_client' >&2
  exit 1
fi

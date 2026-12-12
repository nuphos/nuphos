#!/bin/sh
# In $ALPINE_IMAGE (linux/arm64): static musl jq with the bundled Oniguruma and 16 KB ELF alignment -> /work/out/arm64-v8a/libjq.so
set -eu
. /runtime/upstream.env
apk add --no-cache build-base >/dev/null
src=/work/build/jq-$JQ_VERSION
rm -rf "$src"; mkdir -p /work/build /work/out/arm64-v8a /work/out/licenses/jq
tar -xzf "/work/downloads/jq-$JQ_VERSION.tar.gz" -C /work/build
cd "$src"
./configure --disable-docs --disable-shared --enable-all-static --with-oniguruma=builtin \
  CFLAGS='-O2' LDFLAGS='-Wl,-z,max-page-size=16384' >/dev/null
make -j"$JOBS" >/dev/null
strip -o /work/out/arm64-v8a/libjq.so jq
# COPYING covers jq and the code it includes (decNumber, Heimdal, NetBSD); Oniguruma has its own.
cp COPYING /work/out/licenses/jq/COPYING
cp vendor/oniguruma/COPYING /work/out/licenses/jq/COPYING.oniguruma
